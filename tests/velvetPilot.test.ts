import { expect, it } from 'vitest';
import { wakeProgress } from '../src/cockpit/wakeSignal';
import { region } from '../src/campaign/expedition';
import { CHORUS, ChorusFlight, chorusInputs, chorusStep, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys, createInitialControlState, updateControlLaw } from '../src/sim/controlLaw';
import { type CraftSpawnConfig, FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import type { FlightWorld } from '../src/sim/flightMastery';
import { kinetic } from '../src/sim/flightEnergy';
import { bodyAxes, vLen, vSub } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';
import { DUST_COLUMN } from '../src/sim/worldSurvey';
import { calypsoApproach, resetVelvet, saharaApproach } from '../src/sim/velvetPilot';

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

interface Run {
  mirror?: boolean;
  reverse?: boolean;
  power?: number;
  at?: number;
  back?: number;
  drop?: number;
  aft?: number;
  startX?: number;
  startZ?: number;
  altitude?: number;
  solo?: boolean;
}
function fly(world: FlightWorld, ticks: number, roll: (i: number) => number, run: Run = {}) {
  const sim = new FluidSimEngine(1979);
  const p = spawn(world);
  const enc = region(world);
  if (run.startX !== undefined) p.pos.x = run.startX;
  if (run.startZ !== undefined) p.pos.z = run.startZ;
  if (run.altitude !== undefined) p.pos.y = run.altitude;
  const spawnWing = wingSpawn(p, world);
  if (run.mirror) spawnWing.pos.x = p.pos.x - 18;
  if (run.reverse || run.aft) spawnWing.pos.z = p.pos.z + (run.aft ?? -32);
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: run.solo ? [p] : [p, spawnWing] });
  const [lead, wing] = sim.aircraft;
  const c = lead.flight!.chorus = new ChorusFlight(run.reverse ? 'reverse' : 'practice', world);
  let regroup = false, detour = false, responseCount = 0;
  let minRange = Infinity, maxStep = 0, left = 0, right = 0, peak = 0, power = 0;
  for (let i = 0; i < ticks; i++) {
    const start = run.at ?? 960;
    const finish = start + (run.power ?? 0);
    const inputs: Record<string, RawKeyState> = {
      player: { ...trim, throttleUp: i >= start && i < finish,
        throttleDown: i >= finish && i < finish + (run.back ?? 0), rollRight: roll(i) > 0, rollLeft: roll(i) < 0, resonanceLock: true },
    };
    chorusInputs(sim, inputs);
    const before = { ...(wing ?? lead).pos };
    if (i === run.drop) resetVelvet(c);
    chorusStep(sim, sim.step(inputs));
    if (!wing) continue;
    if (c.wingmate.answerTick === sim.tickCount) responseCount++;
    regroup ||= c.wingmate.regroup;
    detour ||= c.wingmate.steering !== 0;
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
  return { c, minRange, peak, left, right, regroup, detour, responseCount };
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
  expect(reply.c.answered && reply.c.wingmate.passing).toBe(true);
  expect(reply.c.wingmate.answerTick).toBe(203);
  expect(reply.c.ahead).toBeLessThan(-25);
  expect(reply.c.leading || reply.c.exchanged).toBe(false);
  const passive = fly('velvet_shear', 1680, signal);
  expect(passive.c.leading || passive.c.exchanged).toBe(false);
  expect(passive.c.wingmate.crossed).toBe(true);
  const pass = fly('velvet_shear', 1680, signal, { power: 18 });
  expect(pass.c.leading && pass.c.exchanged).toBe(true);
  expect(pass.c.ahead).toBeGreaterThan(16);
  expect(pass.minRange).toBeGreaterThan(14);
}, 20000);


it.each([340, 322])('denies hands-off Sahara even when the wind closes the gap at x=%i', startX => {
  const { c } = fly('grand_harmonic', 4200, () => 0, { startX });
  expect(c.sharedLift).toBe(false);
  expect(c.wingmate.rapport).toBe(0);
}, 20000);

it('requires a flown correction, works on the other wing and in reverse, and forgets a broken line', () => {
  const player = (i: number) => i < 35 ? 1 : 0;
  const mirror = fly('grand_harmonic', 650, i => -player(i), { mirror: true });
  expect(mirror.c.sharedLift).toBe(true);
  const reverse = fly('grand_harmonic', 650, i => i < 20 ? 1 : 0, { reverse: true });
  expect(reverse.c.leading && reverse.c.sharedLift).toBe(true);
  expect(fly('grand_harmonic', 650, player, { drop: 300 }).c.sharedLift).toBe(false);
  expect(fly('grand_harmonic', 650, i => i === 0 ? 1 : 0).c.sharedLift).toBe(false);
}, 20000);

it('stays quiet when flying the two intentional solo legs', () => {
  for (const world of ['calibration', 'twin_mirrors'] as const) {
    expect(fly(world, 30, () => 0, { solo: true }).c.pilotCue).toBe('');
  }
});

it('grants trust once even when Velvet replies to repeated salutes', () => {
  const run = fly('grand_harmonic', 1080, tick => {
    const i = tick % 390;
    return i < 25 ? -1 : i < 75 ? 1 : i < 100 ? -1 : 0;
  });
  expect(run.responseCount).toBeGreaterThanOrEqual(2);
  expect(run.c.wingmate.rapport).toBe(1);
});

it('recovers from an extended gap by flying the longitudinal intercept', () => {
  const run = fly('grand_harmonic', 1920, () => 0, { aft: 120 });
  expect(run.regroup).toBe(true);
  expect(run.c.wingmate.regroup).toBe(false);
  expect(run.c.range).toBeLessThan(65);
});

it('looks ahead over the dunes and breaks toward a clear flank', () => {
  const run = fly('grand_harmonic', 18, () => 0, { startX: -1460, startZ: 518, altitude: 100 });
  expect(run.detour).toBe(true);
  expect(run.c.wingmate.breakaway).toBeGreaterThan(0);
  expect(run.c.sharedLift).toBe(false);
});

it.each([false, true])('shows the work gate even after the timer reaches 1.2 seconds (mirror %s)', mirror => {
  const slide = (i: number) => i < 40 ? (mirror ? -1 : 1) : 0;
  const { c } = fly('grand_harmonic', 365, slide, { mirror });
  const { work, ticks } = c.wingmate;
  expect(ticks).toBeGreaterThanOrEqual(144);
  expect(work).toBeGreaterThan(0);
  expect(work).toBeLessThan(2.45);
  expect(c.sharedLift).toBe(false);
  expect(c.pilotCue).toBe(`HOLD · ${(Math.floor(work * 100) / 100).toFixed(2)}/2.45 J/kg`);
  const earned = fly('grand_harmonic', 450, slide, { mirror }).c;
  expect(earned.sharedLift).toBe(true);
  expect(earned.pilotCue).not.toContain('J/kg');
});

it('runs out the actual breakaway after handoff and preserves a live intrusion', () => {
  const sim = new FluidSimEngine(45153);
  const enc = region('grand_harmonic');
  const p = spawn('grand_harmonic', 103);
  p.pos.y = 1101;
  p.vel.y = 25;
  const w = wingSpawn(p, 'grand_harmonic');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, w] });
  const [lead, wing] = sim.aircraft;
  const c = lead.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
  c.joined = c.sharedLift = true;
  c.orbitCue = 'CLIMB · 1200 M';
  c.wingmate.breakaway = 75;
  // Supply neutral controls directly, as the orbital handoff bypasses velvetInputs.
  const step = () => chorusStep(sim, sim.step({ player: trim, [CHORUS]: trim }));
  for (let i = 1; i < 75; i++) {
    step();
    expect(c.wingmate.breakaway).toBe(75 - i);
    expect(c.pilotCue).toBe('CHORUS · BREAKING WIDE');
  }
  step();
  expect(c.wingmate.breakaway).toBe(0);
  expect(c.pilotCue).toBe('CLIMB · 1200 M');
  // Closing through 16 m within the prediction horizon prevents the
  // previous atmospheric warning from expiring even at a safe range.
  wing.pos = { ...lead.pos, x: lead.pos.x + 19 };
  wing.vel = { ...lead.vel, x: lead.vel.x - 8 };
  c.wingmate.breakaway = 1;
  step();
  expect(c.range).toBeGreaterThan(16);
  expect(c.wingmate.breakaway).toBe(1);
  expect(c.pilotCue).toBe('CHORUS · BREAKING WIDE');
});

it.each([[1100, 1099, 25], [1099, 1100, 25], [1030, 1029, 8]])(
  'keeps pair guidance through a warm handoff at %i/%i m climbing at %i m/s', (height, wingHeight, rate) => {
    const sim = new FluidSimEngine(1979);
    const enc = region('grand_harmonic');
    const p = spawn('grand_harmonic', 103);
    p.pos.y = height;
    p.vel.y = rate;
    const w = wingSpawn(p, 'grand_harmonic');
    w.pos.y = wingHeight;
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, w] });
    const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
    c.joined = c.sharedLift = true;
    const [lead, wing] = sim.aircraft;
    lead.controls.throttleLever = lead.controls.throttle = 0.59;
    wing.controls.throttleLever = wing.controls.throttle = 0.7045;
    let strain = c.wingmate.strain = 0.46;
    // The orbital observer supplies this course before the crew's update.
    c.orbitCue = 'CLIMB · 1200 M';
    for (let i = 0; i < 30; i++) {
      const inputs = { player: { ...trim, throttleUp: true } };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      strain += (wing.controls.throttle - 0.71) / 360;
      expect(c.pilotCue).toBe('CLIMB · 1200 M');
    }
    expect(c.wingmate.strain).toBeGreaterThan(0.35);
    expect(c.wingmate.strain).toBeCloseTo(strain, 8);
  });

it.each(['grand_harmonic', 'velvet_shear', 'free_flight'] as const)(
  'climbs on the remaining rim jets with a stock leader over %s', world => {
    const sim = new FluidSimEngine(1979);
    const enc = region(world);
    const p = spawn(world);
    if (world === 'free_flight') {
      p.pos = enc.playerSpawnPos;
      p.vel = enc.playerSpawnVel;
    }
    const w = wingSpawn(p, world);
    if (world !== 'grand_harmonic') w.pos = { ...p.pos, x: p.pos.x + 10, z: p.pos.z - 38 };
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, w] });
    const [player, wing] = sim.aircraft;
    const c = player.flight!.chorus = new ChorusFlight('rescue', world);
    c.joined = true;
    c.sharedLift = true;
    c.leading = c.exchanged = world !== 'grand_harmonic';
    let rimWork = 0;
    let stalled = false;
    let peakRange = 0;
    for (let i = 0; i < 5900 && wing.pos.y < 1100; i++) {
      const { forward, right } = bodyAxes(player.quat);
      const pitch = 0.33 - forward.y - 0.48 * player.omega.x;
      const bank = right.y + 0.25 * player.omega.z;
      const drift = forward.x - 0.25 * player.omega.y;
      const throttle = player.controls.throttleLever!;
      const inputs: Record<string, RawKeyState> = { player: {
        ...trim, pitchDown: pitch < -0.07, pitchUp: pitch > 0.07,
        rollRight: bank > 0.07, rollLeft: bank < -0.07,
        yawRight: drift < -0.07, yawLeft: drift > 0.07,
        throttleUp: throttle < 0.595, throttleDown: throttle > 0.605,
      } };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      if (wing.controls.signature > 0.25) rimWork += wing.aero.energyBudget!.thrust;
      stalled ||= wing.aero.isStalled;
      peakRange = Math.max(peakRange, c.range);
    }
    expect(wing.pos.y).toBeGreaterThanOrEqual(1100);
    expect(wing.harmony).toBe(65);
    expect(stalled).toBe(false);
    expect(peakRange).toBeLessThan(120);
    expect(c.relativeSpeed).toBeLessThan(15);
    expect(rimWork).toBeGreaterThan(1000);
    expect(wing.controls.boostRequested).toBe(false);
  }, 20000
);


it.each([1450, 1690, 2000])('rejects a cancelled Calypso correction starting on tick %i', at => {
  const signal = (i: number) => i < 25 ? -1 : i < 75 ? 1 : i < 100 ? -1 : 0;
  const { c } = fly('velvet_shear', at + 480, signal, { at, power: 10, back: 8 });
  expect(c.wingmate.passing && c.wingmate.crossed).toBe(true);
  expect(c.leading || c.exchanged || c.wingmate.matched).toBe(false);
});

it.each([
  ...[245, 270, 300, 344, 355, 400].map(x => ({ x, y: 205, z: 460, right: 10, ahead: 38, ticks: 1300, joined: false })),
  ...[324, 335].map(x => ({ x, y: 207, z: 440, right: 12, ahead: 34, ticks: 1350, joined: true })),
])('uses more real rising air by leading from x=$x, y=$y', ({ x, y, z, right, ahead, ticks, joined }) => {
  function intercept(guidance: boolean) {
    const sim = new FluidSimEngine(1979);
    const enc = region('grand_harmonic');
    const player = spawn('grand_harmonic');
    player.pos = { x, y, z };
    const wing = wingSpawn(player, 'grand_harmonic');
    wing.pos = { x: x + right, y, z: z - ahead };
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
    const [p, w] = sim.aircraft;
    const c = p.flight!.chorus = new ChorusFlight('reverse', 'grand_harmonic');
    c.joined = joined;
    let lift = 0;
    let range = 0, peakSpeed = 0;
    for (let i = 0; i < ticks; i++) {
      const survey = sim.survey;
      const inputs = { player: trim };
      // Hide just the radio fix from the controller. Keep the plume moving.
      if (!guidance) sim.survey = undefined;
      chorusInputs(sim, inputs);
      sim.survey = survey;
      chorusStep(sim, sim.step(inputs));
      lift += w.flowSample.thermalUpdraft / 120;
      range = Math.max(range, c.range);
      peakSpeed = Math.max(peakSpeed, c.relativeSpeed);
    }
    expect(range).toBeLessThan(90);
    expect(peakSpeed).toBeLessThan(27);
    if (x === 300) expect(range).toBeLessThan(72);
    if (x === 324) expect(range).toBeLessThan(68);
    if (x === 335) expect(range).toBeLessThan(55);
    if (x === 270 || x === 355) {
      expect(range).toBeLessThan(76);
      expect(peakSpeed).toBeLessThan(16);
    }
    expect(w.harmony).toBe(65);
    return lift;
  }
  expect(intercept(true)).toBeGreaterThan(intercept(false) + 3);
}, 15000);

it('keeps Velvet in front on the reverse delta after a salute', () => {
  const reverse = { reverse: true, aft: -38 };
  expect(fly('velvet_shear', 60, () => 0, reverse).c.pilotCue).toContain('FOLLOW');
  const { c } = fly('velvet_shear', 480, tick => {
    const i = tick - 60;
    return i < 0 ? 0 : i < 25 ? -1 : i < 75 ? 1 : i < 100 ? -1 : 0;
  }, reverse);
  expect(c.answered && c.leading).toBe(true);
  expect(c.wingmate.requested || c.exchanged).toBe(false);
  expect(c.pilotCue).toContain('FOLLOW');
});

it('spares the hot drive in upwash and holds closer on a matched departure', () => {
  function departure(filaments: boolean) {
    const sim = new FluidSimEngine(1979);
    const enc = region('grand_harmonic');
    const p = spawn('grand_harmonic');
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, wingSpawn(p, 'grand_harmonic')] });
    const [lead, wing] = sim.aircraft;
    const c = lead.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
    if (!filaments) {
      const emit = sim.flowField.emitVortexSegment.bind(sim.flowField);
      sim.flowField.emitVortexSegment = (...args) => { if (args[0] !== 'player') emit(...args); };
    }
    function step(keys: RawKeyState) {
      const inputs = { player: keys };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
    }
    let thrust = 0, work = 0;
    for (let i = 0; i < 638; i++) {
      step({ ...trim, rollRight: i < 38 });
      const budget = wing.aero.energyBudget!;
      thrust += budget.thrust;
      work += budget.wakeWork;
    }
    const recovery = { thrust, work, vy: wing.vel.y, strain: c.wingmate.strain };
    let maxRange = 0;
    for (let i = 0; i < 2200; i++) {
      const { forward, right } = bodyAxes(lead.quat);
      const pitch = 0.33 - forward.y - 0.48 * lead.omega.x;
      const bank = right.y + 0.25 * lead.omega.z;
      const drift = forward.x - 0.25 * lead.omega.y;
      const throttle = lead.controls.throttleLever!;
      step({
        ...trim, pitchDown: pitch < -0.07, pitchUp: pitch > 0.07,
        rollRight: bank > 0.07, rollLeft: bank < -0.07,
        yawRight: drift < -0.07, yawLeft: drift > 0.07,
        throttleUp: throttle < 0.58, throttleDown: throttle > 0.62,
      });
      maxRange = Math.max(maxRange, c.range);
    }
    expect(wing.pos.y).toBeGreaterThan(550);
    expect(wing.harmony).toBe(65);
    return { ...recovery, maxRange };
  }
  const coupled = departure(true);
  const control = departure(false);
  expect(control.work).toBe(0);
  expect(coupled.work).toBeGreaterThan(5);
  expect(coupled.thrust).toBeLessThan(control.thrust - 20);
  expect(coupled.vy).toBeGreaterThan(control.vy + 0.3);
  expect(coupled.strain).toBeLessThan(control.strain - 0.015);
  expect(coupled.maxRange).toBeLessThan(control.maxRange - 10);
}, 20000);

it.each([[-35, 14], [-38, 10]])('warns before Chronos, breaks clear even after impact, and leads to lift at %i m', (station, offset) => {
  function approach(respond: boolean) {
    const sim = new FluidSimEngine(1979);
    const enc = region('grand_harmonic');
    const player = spawn('grand_harmonic', 75);
    player.pos = { x: 370, y: 250, z: 490 };
    const wing = wingSpawn(player, 'grand_harmonic');
    wing.pos = { x: 370 + offset, y: 250, z: 490 + station };
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
    const [p, w] = sim.aircraft;
    const c = p.flight!.chorus = new ChorusFlight('reverse', 'grand_harmonic');
    c.joined = true;
    let approach = Infinity, alarm = Infinity, contact = Infinity;
    let range = 0, separation = Infinity, clearance = Infinity, lift = 0;
    for (let i = 0; i < 1370; i++) {
      const t = i - approach;
      const inputs = { player: { ...trim, pitchDown: respond && t >= 160 && t < 210,
        pitchUp: respond && t >= 270 && t < 295 } };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      if (c.pilotCue.includes('DESCEND')) approach = Math.min(approach, i);
      if (c.pilotCue.includes('MOON')) alarm = Math.min(alarm, i);
      if (sim.gravity.sample(p.pos).dominantBodyDist < 8.01) contact = Math.min(contact, i);
      clearance = Math.min(clearance, sim.gravity.sample(w.pos).dominantBodyDist);
      range = Math.max(range, c.range);
      separation = Math.min(separation, c.range);
      lift += w.flowSample.thermalUpdraft / 120;
    }
    expect(approach).toBeLessThan(60);
    expect(w.harmony).toBe(65);
    expect(separation).toBeGreaterThan(16);
    return { alarm, contact, range, clearance, lift };
  }
  const ignored = approach(false);
  expect(ignored.contact).toBeLessThan(1350);
  expect(ignored.alarm).toBeLessThan(ignored.contact - 240);
  expect(ignored.range).toBeLessThan(85);
  expect(ignored.clearance).toBeGreaterThan(20);
  const followed = approach(true);
  expect(followed.contact).toBe(Infinity);
  expect(followed.range).toBeLessThan(115);
  expect(followed.clearance).toBeGreaterThan(100);
  expect(followed.lift).toBeGreaterThan(ignored.lift + 15);
}, 30000);

it('gives a flyable cooling action, then reports the tighter echelon after trust is earned', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  const player = spawn('grand_harmonic');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'grand_harmonic')] });
  const [p, w] = sim.aircraft;
  const c = p.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
  c.wingmate.strain = 0.7;
  let coolingTarget = 0, maxRange = 0;
  for (let i = 0; i < 1050; i++) {
    const inputs = { player: { ...trim, throttleCut: i === 2 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (i === 1) expect(c.pilotCue).toContain('0 FOR IDLE');
    const target = /^HOT · IAS (\d+) KT$/.exec(c.pilotCue);
    if (target) coolingTarget = Number(target[1]);
    maxRange = Math.max(maxRange, c.range);
  }
  // At 65 m/s true airspeed this hot approach reads 117 kt on the dial.
  expect(coolingTarget).toBe(117);
  expect(Math.abs(p.aero.indicatedAirspeedMs! * 1.94384 - coolingTarget)).toBeLessThan(2);
  expect(Math.abs(p.aero.airspeed - 65)).toBeLessThan(1);
  expect(c.wingmate.strain).toBeLessThan(0.1);
  expect(maxRange).toBeLessThan(50);
  expect(w.aero.airspeed).toBeGreaterThan(60);
  expect(c.wingmate.offset).toBe(18);
  const pass = fly('grand_harmonic', 720, i => i < 45 ? 1 : 0).c;
  expect(pass.wingmate.offset).toBe(16.5);
  expect(pass.pilotCue).toContain('16.5M OFFSET');
}, 20000);

it('recomputes a hot-drive target in knots for a denser atmosphere', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('free_flight');
  const player = spawn('free_flight');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'free_flight')] });
  const p = sim.getPlayer()!;
  const c = p.flight!.chorus = new ChorusFlight('practice', 'free_flight');
  c.wingmate.strain = 0.7;
  for (let i = 0; i < 1050; i++) {
    const inputs = { player: { ...trim, throttleCut: i === 2 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (i === 240) expect(c.pilotCue).toBe('HOT · IAS 125 KT');
  }
  expect(Math.abs(p.aero.indicatedAirspeedMs! * 1.94384 - 125)).toBeLessThan(1);
  expect(Math.abs(p.aero.airspeed - 65)).toBeLessThan(1);
});

it.each([false, true])('calls a lost bank before prescribing a fresh mirrored correction (mirror %s)', mirror => {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  const player = spawn('grand_harmonic');
  const wing = wingSpawn(player, 'grand_harmonic');
  if (mirror) wing.pos.x = player.pos.x - 18;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const [p, w] = sim.aircraft;
  const c = p.flight!.chorus = new ChorusFlight('rescue', 'grand_harmonic');
  c.joined = true;
  let wake = 0, seenRelease = false, seenLevel = false, seenRest = false;
  for (let i = 0; i < 1450; i++) {
    const roll = i < 68 || (i >= 720 && i < 756);
    const inputs = { player: { ...trim, rollLeft: roll && mirror, rollRight: roll && !mirror } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    wake += w.aero.energyBudget!.wakeWork;
    seenRelease ||= c.pilotCue.startsWith('RELEASE');
    seenLevel ||= c.pilotCue === 'RETRY · LEVEL WINGS';
    seenRest ||= c.wingmate.resting;
    if (i === 719) {
      expect(seenRelease && seenLevel && seenRest).toBe(true);
      expect(wake).toBeGreaterThan(9);
      expect(c.sharedLift).toBe(false);
      expect(c.wingmate.work).toBe(0);
      expect(c.pilotCue).toBe(`RETRY · ${mirror ? 'A' : 'D'} 0.3S RELEASE`);
    }
  }
  expect(c.sharedLift).toBe(true);
  expect(c.wingmate.retry).toBeUndefined();
  expect(c.wingmate.rapport).toBe(1);
}, 20000);

it('guides a gentler bank straight into the shared lift window', () => {
  const { c } = fly('grand_harmonic', 600, i => i < 63 ? 1 : 0);
  expect(c.sharedLift).toBe(true);
  expect(c.wingmate.retry).toBeUndefined();
  expect(c.pilotCue).toBe('CHORUS · I FEEL IT');
});

it('unloads before abrupt ridge lift without abandoning the approach to Calypso mist', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'velvet_shear')] });
  const [p, w] = sim.aircraft;
  const c = p.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  c.joined = true;
  let peak = 0, unloaded = false, wet = 0, wingWet = 0, range = 0;
  for (let i = 0; i < 4850; i++) {
    let keys: RawKeyState;
    if (i < 1500) {
      keys = { ...trim, rollLeft: i < 25 || (i >= 75 && i < 100),
        rollRight: i >= 25 && i < 75, throttleUp: i >= 960 && i < 978 };
    } else {
      // Fly the charted 175 m approach, using the bridge itself as the bearing.
      const { forward, right } = bodyAxes(p.quat);
      const bank = right.y + p.omega.z * 0.25;
      const drift = forward.x - p.omega.y * 0.25;
      const aim = Math.max(-0.22, Math.min(0.22, (sim.survey!.target.x - p.pos.x) * 0.003));
      const pitch = Math.max(-0.21, (175 - p.pos.y) * 0.004) - forward.y - 0.42 * p.omega.x;
      keys = { ...trim, pitchDown: pitch < -0.03, pitchUp: pitch > 0.03,
        rollRight: bank > 0.04, rollLeft: bank < -0.04, yawRight: drift < aim - 0.04,
        yawLeft: drift > aim + 0.04, throttleDown: i >= 1600 && i < 1620 };
    }
    const inputs = { player: keys };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    unloaded ||= c.wingmate.gust > 12 && w.controls.pitch < -0.1;
    peak = Math.max(peak, Math.abs(w.aero.gLoad));
    range = Math.max(range, c.range);
    wet = Math.max(wet, p.aero.waterfallProximity ?? 0);
    wingWet = Math.max(wingWet, w.aero.waterfallProximity ?? 0);
  }
  expect(c.exchanged).toBe(true);
  expect(unloaded).toBe(true);
  expect(peak).toBeLessThan(6.5);
  expect(range).toBeLessThan(60);
  expect(Math.min(wet, wingWet)).toBeGreaterThan(0.3);
  expect(w.harmony).toBe(65);
}, 30000);

it.each(['velvet_shear', 'grand_harmonic'] as const)(
  'rejects a one-sided bank plus two key flicks in %s, even with a valid keyboard pulse', world => {
    const { c, responseCount } = fly(world, 730, i => i < 41 || i === 51 ? 1 : i === 50 ? -1 : 0);
    expect(responseCount).toBe(0);
    expect(c.answered || c.wingmate.saluted || c.wingmate.requested || c.leading).toBe(false);
    // A genuine wake correction still earns one measure of trust.
    expect(c.sharedLift).toBe(world === 'grand_harmonic');
    expect(c.wingmate.rapport).toBe(Number(c.sharedLift));
  }
);

it('requires a driven third stroke and accepts brisk and unhurried salutes on either wing', () => {
  const early = fly('velvet_shear', 320, i => i < 25 || i === 75 ? 1 : i < 75 ? -1 : 0);
  expect(early.c.wingmate.requested || early.c.answered || early.c.leading).toBe(false);
  for (const beat of [18, 30]) for (const side of [-1, 1]) {
    const { c, responseCount } = fly('velvet_shear', 320,
      i => i < beat ? side : i < 3 * beat ? -side : i < 4 * beat ? side : 0);
    expect(responseCount).toBe(1);
    expect(c.wingmate.requested && c.answered && c.wingmate.passing).toBe(true);
    expect(c.leading || c.exchanged).toBe(false);
  }
}, 20000);

it.each([false, true])('calls and flies the opposite correction after starting wide (mirror %s)', mirror => {
  const sign = mirror ? -1 : 1;
  const sidestep = (i: number) => i < 41 ? -sign : i >= 360 && i < 396 ? sign : 0;
  const { c } = fly('grand_harmonic', 365, sidestep, { mirror });
  expect(c.pilotCue).toBe('CHORUS · EASE ' + (mirror ? 'LEFT' : 'RIGHT'));
  expect(c.wingmate.shift?.sign).toBe(sign);
  expect(c.wingmate.shift?.pressed).toBeLessThan(6);
  const result = fly('grand_harmonic', 1280, sidestep, { mirror });
  expect(result.c.sharedLift).toBe(true);
  expect(result.c.wingmate.rapport).toBe(1);
  expect(result.c.wingmate.retry).toBeUndefined();
}, 20000);

it.each([false, true])('announces the live reply while rocking through level on either wing (mirror %s)', mirror => {
  const side = mirror ? -1 : 1;
  const pass = fly('grand_harmonic', 565, i => i < 41 ? side : 0, { mirror });
  expect(pass.c.sharedLift).toBe(true);
  expect(pass.left).toBeLessThan(-0.09);
  expect(pass.right).toBeGreaterThan(0.09);
  expect(pass.c.answered).toBe(false);
  expect(fly('grand_harmonic', 485, i => i < 41 ? side : 0, { mirror }).c.pilotCue)
    .toBe('CHORUS · WATCH ME ROCK');
}, 20000);

it('keeps pauses and a held third stroke within one signal, then allows the same starting wing', () => {
  const state = createInitialControlState();
  const stick = (direction: number, ticks: number) => {
    let pulses = 0;
    for (let i = 0; i < ticks; i++) {
      updateControlLaw(state, { ...trim, rollLeft: direction < 0, rollRight: direction > 0 },
        FIXED_DT, 'sol_drifter', 2500, 0, 1, true);
      if (state.wingRockSalutePulse) pulses++;
    }
    return pulses;
  };
  for (const side of [-1, -1, 1, 1]) {
    expect(stick(side, 18)).toBe(0);
    stick(0, 4);
    expect(stick(side, 5)).toBe(0);
    expect(state._saluteSeq).toBe(1);
    expect(stick(-side, 46)).toBe(0);
    stick(0, 4);
    expect(stick(-side, 5)).toBe(0);
    expect(state._saluteSeq).toBe(2);
    expect(stick(side, 90)).toBe(1);
    expect(state.saluteProgress).toBe(0);
    expect(stick(0, 1)).toBe(0);
    expect(state._lastRollDir).toBe(0);
  }
});

it.each([-1, 1])('answers a deliberate same-wing retry after a shallow gesture (side %i)', side => {
  const repeat = (first: number, second: number) => (tick: number) => {
    const beat = tick < 410 ? first : second;
    const i = tick < 410 ? tick : tick - 410;
    return i < beat ? side : i < 3 * beat ? -side : i < 4 * beat ? side : 0;
  };
  const retry = fly('velvet_shear', 750, repeat(11, 23));
  expect(retry.responseCount).toBe(1);
  expect(retry.c.wingmate.answerTick).toBeGreaterThan(410);
  expect(retry.c.wingmate.passing && retry.c.wingmate.requested).toBe(true);
  expect(retry.c.leading || retry.c.exchanged).toBe(false);
  const double = fly('grand_harmonic', 750, repeat(23, 23));
  expect(double.responseCount).toBe(2);
  expect(double.c.wingmate.rapport).toBe(1);
  const flicks = fly('grand_harmonic', 750, repeat(11, 11));
  expect(flicks.responseCount).toBe(0);
  expect(flicks.c.wingmate.rapport).toBe(0);
}, 20000);

it('credits an answered crew salute only once and leaves solo salute timing intact', () => {
  function signal(withWing: boolean) {
    const sim = new FluidSimEngine(1979);
    const enc = region('grand_harmonic');
    const p = spawn('grand_harmonic');
    const spawns = withWing ? [p, wingSpawn(p, 'grand_harmonic')] : [p];
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns });
    const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
    const radio: number[] = [], replies: number[] = [];
    for (let i = 0; i < 1120; i++) {
      const j = (i - 350) % 410;
      const flick = i < 3;
      const inputs = { player: { ...trim,
        rollLeft: flick ? i !== 1 : j >= 0 && (j < 23 || j >= 69 && j < 92),
        rollRight: flick ? i === 1 : j >= 23 && j < 69 } };
      chorusInputs(sim, inputs);
      const s = sim.step(inputs);
      chorusStep(sim, s);
      if (s.recentSalute) radio.push(sim.tickCount);
      if (c.wingmate.answerTick === sim.tickCount) replies.push(sim.tickCount);
      if (i === 349) {
        expect(sim.encounter.saluteAcknowledged).toBe(!withWing);
        expect(sim.encounter.honorScore).toBe(withWing ? 55 : 67);
      }
    }
    return { radio, replies, scores: sim.encounter.honorEvents.filter(e => e.kind === 'wing_rock_salute') };
  }
  const solo = signal(false);
  expect(solo.radio[0]).toBe(3);
  expect(solo.scores).toHaveLength(1);
  const crew = signal(true);
  expect(crew.replies).toHaveLength(2);
  expect(crew.radio).toEqual([crew.replies[0] + 1]);
  expect(crew.scores).toHaveLength(1);
  expect(crew.scores[0].delta).toBe(12);
}, 20000);

it.each([15, 20, 30, 40])('teaches a longer middle stroke after three equal %i-tick presses', beat => {
  const side = beat <= 20 ? -1 : 1;
  const same = (i: number) => i < beat ? side : i < 2 * beat ? -side : i < 3 * beat ? side : 0;
  const missed = fly('velvet_shear', 270, same);
  expect(missed.c.pilotCue).toBe('ROCK · HOLD MIDDLE 2×');
  expect(missed.c.answered || missed.c.wingmate.requested).toBe(false);
  const corrected = fly('velvet_shear', 760, tick => {
    const i = tick - 410;
    return i < 0 ? same(tick) : i < 23 ? side : i < 69 ? -side : i < 92 ? side : 0;
  });
  expect(corrected.responseCount).toBe(1);
  expect(corrected.c.wingmate.passing && corrected.c.answered).toBe(true);
  expect(corrected.c.pilotCue).not.toContain('ROCK');
  expect(corrected.c.leading || corrected.c.exchanged).toBe(false);
});

it('distinguishes an undersized gesture from an early reversal', () => {
  const prompt = fly('velvet_shear', 24, () => 0);
  expect(prompt.c.pilotCue).toBe('ROCK · A-D-A 1-2-1');
  const shallow = fly('velvet_shear', 260, i => i < 11 ? -1 : i < 33 ? 1 : i < 44 ? -1 : 0);
  expect(shallow.c.pilotCue).toBe('ROCK · DEEPER 1-2-1');
  expect(shallow.c.answered || shallow.c.leading).toBe(false);
});

it('holds the reverse line from the first wingtip transfer to a shared dust crossing', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  const player = spawn('grand_harmonic');
  const wing = wingSpawn(player, 'grand_harmonic');
  wing.pos.z = player.pos.z - 32;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const [p, w] = sim.aircraft;
  const c = p.flight!.chorus = new ChorusFlight('reverse', 'grand_harmonic');
  c.joined = true;
  // Velvet has already flown home once. The tighter echelon changes
  // which filaments the player crosses along the 2.5 km approach.
  Object.assign(c.wingmate, { strain: 0.05, liftShared: true, traded: true, saluted: true });
  let playerLift = 0, wingLift = 0, separation = 0;
  for (let i = 0; i < 3880; i++) {
    const inputs = { player: { ...trim, rollRight: i < 20, rollLeft: i >= 740 && i < 788,
      pitchUp: i >= 3050 && i < 3062 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    separation = Math.max(separation, c.range);
    if (p.vel.y > 0) playerLift = Math.max(playerLift, p.flowSample.thermalUpdraft);
    if (w.vel.y > 0) wingLift = Math.max(wingLift, w.flowSample.thermalUpdraft);
  }
  expect(c.leading && c.sharedLift).toBe(true);
  expect(Math.min(wingLift, playerLift)).toBeGreaterThan(4);
  expect(separation).toBeLessThan(55);
  expect(w.harmony).toBe(65);
}, 30000);

it('distinguishes a short lever tap from spooling, velocity convergence and the actual hold', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'velvet_shear')] });
  const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  let released = 0, matched = 0, traded = 0;
  for (let i = 0; i < 1670; i++) {
    const inputs = { player: { ...trim, rollLeft: i < 25 || (i >= 75 && i < 100),
      rollRight: i >= 25 && i < 75, throttleUp: (i >= 960 && i < 966) || (i >= 990 && i < 1002) } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (i === 958) expect(c.pilotCue).toContain('TAP SHIFT');
    if (i === 989) expect(c.pilotCue).toBe('SHIFT · MORE POWER');
    if (!released && c.pilotCue.includes('RELEASE SHIFT')) released = i;
    if (i === 1002) expect(c.pilotCue).toBe('THRUST · SPOOLING');
    if (i === 1130) {
      expect(c.pilotCue).toBe('POWER SET · WAIT');
      expect(c.exchanged || c.wingmate.matched).toBe(false);
    }
    if (!matched && c.wingmate.matched) matched = i;
    if (!traded && c.exchanged) traded = i;
    if (released && !traded) expect(c.pilotCue).not.toContain('TAP SHIFT');
  }
  expect(released).toBe(993);
  expect(matched).toBeGreaterThan(1130);
  expect(traded).toBeGreaterThanOrEqual(matched + 119);
}, 20000);

it('reassesses a fading column and turns toward stronger lift without changing the lead', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  const player = spawn('grand_harmonic');
  player.pos = { x: 350, y: 205, z: 460 };
  const wing = wingSpawn(player, 'grand_harmonic');
  wing.pos = { x: 360, y: 205, z: 422 };
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('reverse', 'grand_harmonic');
  c.joined = true;
  const dust = sim.flowField.thermals.find(column => column.id === DUST_COLUMN)!;
  for (let i = 0; i < 150; i++) {
    if (i === 15) {
      expect(c.wingmate.column).toBe(DUST_COLUMN);
      dust.peakUpdraft *= 0.35;
    }
    const inputs = { player: trim };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    expect(c.range).toBeLessThan(50);
  }
  const target = sim.flowField.thermals.find(column => column.id === c.wingmate.column);
  expect(target?.peakUpdraft).toBeGreaterThan(dust.peakUpdraft);
  expect(c.leading).toBe(true);
});

it.each([
  { tier: 'sol_drifter', side: 1, speed: 67, reply: 203 },
  { tier: 'velvet_saucer', side: 1, speed: 67, reply: 206 },
  { tier: 'stardust', side: 1, speed: 67, reply: 201 },
  { tier: 'velvet_saucer', side: -1, speed: 67, reply: 206 },
  { tier: 'stardust', side: 1, speed: 73, reply: 201 },
] as const)('plans a clear Calypso pass with $tier on side $side at $speed m/s', ({ tier, side, speed, reply }) => {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear', speed);
  player.tier = tier;
  const wing = wingSpawn(player, 'velvet_shear');
  wing.pos.x = player.pos.x + 18 * side;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  let crossed = 0, accepted = 0, provisional = false, breaks = 0, min = Infinity;
  for (let i = 0; i < 1680; i++) {
    const direction = i < 25 || (i >= 75 && i < 100) ? -side : i >= 25 && i < 75 ? side : 0;
    const inputs = { player: { ...trim, rollLeft: direction < 0, rollRight: direction > 0,
      throttleUp: crossed > 0 && i >= crossed + 65 && i < crossed + 83 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (sim.tickCount === reply) {
      expect(c.answered && c.wingmate.passing).toBe(true);
      expect(c.wingmate.answerTick).toBe(reply);
      expect(c.ahead).toBeLessThan(-25);
      expect(c.pilotCue).toBe(side > 0 ? 'I PASS R · HOLD POWER' : 'I PASS L · HOLD POWER');
    }
    min = Math.min(c.range, min);
    if (c.wingmate.breakaway) breaks++;
    if (!crossed && c.wingmate.crossed) crossed = i;
    if (c.leading && !c.exchanged) provisional = true;
    if (!accepted && c.leading) {
      accepted = i;
      expect(c.wingmate.stable).toBeGreaterThanOrEqual(120);
      expect(c.ahead).toBeGreaterThan(16);
      expect(c.relativeSpeed).toBeLessThan(8);
    }
  }
  expect(breaks).toBe(0);
  expect(min).toBeGreaterThan(17);
  expect(provisional).toBe(false);
  expect(crossed).toBeGreaterThan(reply);
  expect(accepted).toBeGreaterThan(crossed + 120);
  expect(c.exchanged && c.leading && !c.wingmate.passing).toBe(true);
}, 20000);

it('still breaks away immediately inside the collision margin', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  const wing = wingSpawn(player, 'velvet_shear');
  wing.pos = { ...player.pos, x: player.pos.x + 14.8 };
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  for (let i = 0; i < 2; i++) {
    const inputs = { player: trim };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
  }
  expect(c.range).toBeLessThan(15);
  expect(c.wingmate.breakaway).toBe(180);
  expect(c.pilotCue).toBe('CHORUS · BREAKING WIDE');
  expect(c.leading || c.exchanged).toBe(false);
});

it.each([[80, 19], [82, 21]])('keeps the Calypso pass flyable after a %i-tick push and recovery', (push, tap) => {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'velvet_shear')] });
  const p = sim.getPlayer()!;
  const c = p.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  c.joined = true;
  const rock = 8 + push + 153;
  let low = 0, shift = Infinity, hold = 0, worstHeight = 0;
  for (let i = 0; i < 2450 && !c.exchanged; i++) {
    const t = i - rock;
    const inputs = { player: { ...trim, pitchDown: i >= 8 && i < 8 + push,
      rollLeft: (t >= 0 && t < 24) || (t >= 72 && t < 96), rollRight: t >= 24 && t < 72,
      throttleUp: i >= shift && i < shift + tap } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    low = Math.min(low, p.aero.gLoad);
    // Scan the instrument every fifth of a second and allow another
    // fifth for the pilot to respond. A one-frame cue is insufficient.
    if (shift === Infinity && (t + 1) % 24 === 0 && c.pilotCue.includes('TAP SHIFT')) {
      expect(c.wingmate.crossed && c.wingmate.passing).toBe(true);
      shift = sim.tickCount + 24;
    }
    if (!c.wingmate.crossed || c.exchanged) continue;
    if (i < shift) expect(c.pilotCue).toBe('CHORUS · TAP SHIFT');
    expect(c.pilotCue).not.toContain('60%');
    expect(c.leading).toBe(false);
    worstHeight = Math.max(worstHeight, Math.abs(c.above));
    if (c.pilotCue.endsWith('HOLD FORM')) hold++;
  }
  expect(low).toBeLessThan(-3);
  expect(shift).toBeLessThan(1700);
  expect(worstHeight).toBeLessThan(13);
  expect(hold).toBeGreaterThanOrEqual(119);
  expect(c.exchanged && c.leading && c.wingmate.stable >= 120).toBe(true);
  expect(c.relativeSpeed).toBeLessThan(8);
  expect(p.vel.y).toBeGreaterThan(10);
  // Celebrate the closer echelon first, then resume departure advice.
  for (let i = 0; i < 179; i++) {
    expect(c.pilotCue).toBe('FOLLOW · 16.5M OFFSET');
    const inputs = { player: trim };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
  }
  expect(p.vel.y).toBeGreaterThan(10);
  expect(c.pilotCue).toBe('CHORUS · CLIMB 60%');
}, 20000);

it.each([[536, 252], [563, 206]])('breaks before an intruding yaw at %i and makes room for a new pass', (at, held) => {
  const sim = new FluidSimEngine(1979);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'velvet_shear')] });
  const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  c.joined = true;
  let nearest = Infinity, abeam = 0, warning = Infinity, retry = Infinity;
  for (let i = 0; i < 1650; i++) {
    const inputs = { player: { ...trim, rollLeft: i < 25 || (i >= 74 && i < 97),
      rollRight: i >= 25 && i < 74, yawRight: i >= at && i < at + held,
      throttleUp: i >= retry && i < retry + 19 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (c.range < nearest) {
      nearest = c.range;
      abeam = i;
    }
    if (c.wingmate.breakaway) {
      warning = Math.min(warning, i);
      expect(c.pilotCue).toBe('CHORUS · BREAKING WIDE');
      expect(c.wingmate.correction).toBeUndefined();
      expect(c.exchanged || c.leading).toBe(false);
    }
    if (c.pilotCue.includes('TAP SHIFT')) retry = Math.min(retry, i + 45);
  }
  expect(nearest).toBeGreaterThan(16);
  expect(warning).toBeLessThan(abeam - 55);
  expect(retry).toBeGreaterThan(abeam + 100);
  expect(c.exchanged && c.leading).toBe(true);
}, 20000);

it('calls a second tap only on a fast opening and rewards it with an earlier, tighter handoff', () => {
  function exchange(tap: boolean) {
    const sim = new FluidSimEngine(1979);
    const enc = region('velvet_shear');
    const player = spawn('velvet_shear');
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'velvet_shear')] });
    const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
    c.joined = true;
    let first = Infinity, second = Infinity;
    for (let i = 0; i < 2400 && !c.exchanged; i++) {
      const t = i - 241;
      const inputs = { player: { ...trim, pitchDown: i >= 8 && i < 88,
        rollLeft: (t >= 0 && t < 25) || (t >= 74 && t < 97), rollRight: t >= 25 && t < 74,
        throttleUp: (i >= first && i < first + 19) || (tap && i >= second && i < second + 17) } };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      if (c.pilotCue.includes('TAP SHIFT')) first = Math.min(first, i + 45);
      if (c.pilotCue === 'SHIFT · TAP TO CLOSE') {
        second = Math.min(second, i + 36);
        expect(c.closing).toBeLessThan(-4);
        expect(c.ahead).toBeGreaterThan(16);
        expect(c.relativeSpeed).toBeGreaterThan(8.5);
      }
    }
    expect(second).toBeLessThan(2000);
    expect(c.exchanged && c.wingmate.stable >= 120).toBe(true);
    return { tick: sim.tickCount, range: c.range, speed: c.relativeSpeed };
  }
  const once = exchange(false);
  const twice = exchange(true);
  expect(twice.tick).toBeLessThan(once.tick - 30);
  expect(twice.range).toBeLessThan(once.range - 2);
  expect(twice.speed).toBeLessThan(once.speed);
}, 20000);

it.each([1, -1])('coaches the opposite wing after a prolonged yaw through the pass on side %i', side => {
  const sim = new FluidSimEngine(20261);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  const wing = wingSpawn(player, 'velvet_shear');
  wing.pos.x = player.pos.x + 18 * side;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
  const p = sim.getPlayer()!;
  const c = p.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  c.joined = true;
  const yawAt = side > 0 ? 515 : 490;
  let broken = false, advice = 0, recover = Infinity, tap = Infinity;
  for (let i = 0; i < 1800 && !c.exchanged; i++) {
    const t = i - 13;
    const rock = t < 0 || t >= 92 ? 0 : t < 23 || t >= 69 ? -side : side;
    const yaw = i >= yawAt && i < yawAt + 380;
    const roll = i >= recover && i < recover + 122 ? -side : rock;
    const inputs = { player: { ...trim, rollLeft: roll < 0, rollRight: roll > 0,
      yawRight: yaw && side > 0, yawLeft: yaw && side < 0, throttleUp: i >= tap && i < tap + 18 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    expect(c.range).toBeGreaterThan(16);
    broken ||= !!c.wingmate.breakaway;
    // Ignore the first call and fly the full yaw. The instruction must
    // still be available after the urgent breakaway has cleared.
    if (c.pilotCue.includes('TO LEVEL')) {
      expect(c.pilotCue).toBe(side > 0 ? 'BANK · A TO LEVEL' : 'BANK · D TO LEVEL');
      if (broken) {
        advice++;
        if (i % 19 === 4) recover = Math.min(recover, i + 40);
      }
    }
    if (i < recover) expect(c.pilotCue).not.toContain('SHIFT');
    if (c.pilotCue.includes('TAP SHIFT') && i % 19 === 4) {
      expect(Math.abs(bodyAxes(p.quat).right.y)).toBeLessThan(0.3);
      tap = Math.min(tap, i + 31);
    }
  }
  expect(advice).toBeGreaterThan(120);
  expect(recover).toBeLessThan(1100);
  expect(tap).toBeGreaterThan(recover + 85);
  expect(c.exchanged && c.leading).toBe(true);
  expect(c.wingmate.stable).toBe(120);
}, 20000);

it.each([1, -1])('requires an actual Stardust pass when the nose swings across the wing on side %i', side => {
  function skid(recover: boolean) {
    const sim = new FluidSimEngine(31165);
    const enc = region('velvet_shear');
    const player = spawn('velvet_shear');
    player.tier = 'stardust';
    const wing = wingSpawn(player, 'velvet_shear');
    wing.pos.x = player.pos.x + 18 * side;
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wing] });
    const [p, w] = sim.aircraft;
    const c = p.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
    c.joined = true;
    let release = Infinity, tap = recover ? Infinity : 679;
    let falseCross = 0, regroup = 0, closest = Infinity;
    for (let i = 0; i < 1600 && !c.exchanged; i++) {
      const t = i - 11;
      const rock = t < 0 || t >= 92 ? 0 : t < 23 || t >= 69 ? -side : side;
      const yaw = i >= 526 && i < (recover ? release : 897);
      const inputs = { player: { ...trim, rollLeft: rock < 0, rollRight: rock > 0,
        yawRight: yaw && side > 0, yawLeft: yaw && side < 0, throttleUp: i >= tap && i < tap + 18 } };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      closest = Math.min(closest, c.range);
      if (c.pilotCue === (side > 0 ? 'RELEASE E · HOLD LINE' : 'RELEASE Q · HOLD LINE')) {
        release = Math.min(release, sim.tickCount + 50);
      }
      const d = vSub(w.pos, p.pos);
      const ahead = d.x * p.vel.x + d.y * p.vel.y + d.z * p.vel.z;
      if (c.ahead > 0 && ahead < 0) {
        falseCross++;
        expect(c.wingmate.crossed).toBe(false);
      }
      if (c.wingmate.regroup) {
        regroup++;
        expect(c.wingmate.correction).toBeUndefined();
        expect(c.pilotCue).not.toContain('SHIFT');
      }
      if (c.pilotCue.includes('TAP SHIFT')) {
        expect(ahead).toBeGreaterThan(0);
        expect(c.range).toBeLessThan(82);
        expect(c.relativeSpeed).toBeLessThan(18);
        tap = Math.min(tap, sim.tickCount + 38);
      }
    }
    expect(release).toBeLessThan(645);
    expect(closest).toBeGreaterThan(16);
    return { c, falseCross, regroup };
  }
  const missed = skid(false);
  expect(missed.falseCross).toBeGreaterThan(60);
  expect(missed.regroup).toBeGreaterThan(300);
  expect(missed.c.exchanged || missed.c.leading).toBe(false);
  const recovered = skid(true);
  expect(recovered.c.leading && recovered.c.exchanged).toBe(true);
  expect(recovered.c.wingmate.stable).toBe(120);
}, 20000);

it('goes from genuine spool lag straight to a stable hold on a quick recovery', () => {
  const sim = new FluidSimEngine(31165);
  const enc = region('velvet_shear');
  const player = spawn('velvet_shear');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [player, wingSpawn(player, 'velvet_shear')] });
  const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
  c.joined = true;
  let spool = 0, steady = 0;
  for (let i = 0; i < 1500 && !c.exchanged; i++) {
    const inputs = { player: { ...trim, rollLeft: (i >= 14 && i < 38) || (i >= 86 && i < 110) ||
      (i >= 1032 && i < 1192), rollRight: i >= 38 && i < 86, yawRight: i >= 528 && i < 902,
      throttleUp: i >= 1192 && i < 1212 } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (i < 1192) continue;
    expect(c.pilotCue).not.toBe('SHIFT · MORE POWER');
    expect(c.pilotCue).not.toBe('POWER SET · WAIT');
    if (c.pilotCue === 'THRUST · SPOOLING') spool++;
    if (c.pilotCue === 'CHORUS · HOLD FORM') {
      expect(c.wingmate.stable).toBe(++steady);
      expect(c.relativeSpeed).toBeLessThan(8);
    }
  }
  expect(spool).toBeGreaterThan(48);
  expect(steady).toBe(119);
  expect(c.exchanged).toBe(true);
}, 20000);

it.each([[770, 1080], [774, 1097], [778, 1097]])(
  'goes straight to the measured hold after left rudder ends at tick %i', (release, tap) => {
    const sim = new FluidSimEngine(8237);
    const enc = region('velvet_shear');
    const p = spawn('velvet_shear');
    const w = wingSpawn(p, 'velvet_shear');
    w.pos.x = p.pos.x - 18;
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, w] });
    const c = sim.getPlayer()!.flight!.chorus = new ChorusFlight('practice', 'velvet_shear');
    c.joined = true;
    let spool = 0, hold = 0;
    for (let i = 0; i < 1400; i++) {
      const inputs = { player: { ...trim, rollRight: (i >= 17 && i < 41) || (i >= 89 && i < 113),
        rollLeft: i >= 41 && i < 89, yawLeft: i >= 537 && i < release, throttleUp: i >= tap && i < tap + 19 } };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      if (c.pilotCue === 'THRUST · SPOOLING') spool++;
      expect(c.pilotCue).not.toBe('POWER SET · WAIT');
      if (c.pilotCue === 'CHORUS · HOLD FORM') {
        expect(c.relativeSpeed).toBeLessThan(8);
        expect(c.wingmate.stable).toBe(++hold);
      }
    }
    expect(spool).toBeGreaterThan(95);
    expect(hold).toBe(119);
    expect(c.exchanged).toBe(true);
  }, 20000);

it.each([[-5, 74], [4.8, 74], [-5, 82], [5, 82]])(
  'escapes the occupied vortex outboard at %i m and %i m/s', (side, speed) => {
    const sim = new FluidSimEngine(15107);
    const enc = region('grand_harmonic');
    const p = spawn('grand_harmonic', speed);
    const w = wingSpawn(p, 'grand_harmonic');
    w.pos.x = p.pos.x + side;
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, w] });
    const [lead, wing] = sim.aircraft;
    const c = lead.flight!.chorus = new ChorusFlight('practice', 'grand_harmonic');
    let warning = 0, cleared = 0, exposure = 0, work = 0, minimum = Infinity;
    for (let i = 0; i < 655; i++) {
      const inputs = { player: trim };
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
      if (c.wingmate.breakaway && !warning) warning = i + 1;
      if (!c.wingmate.breakaway && warning && !cleared) cleared = i + 1;
      if (wing.flowSample.wakeCoreHazard > 0.08) exposure++;
      minimum = Math.min(minimum, (wing.pos.x - lead.pos.x) * Math.sign(side));
      work += wing.aero.energyBudget!.wakeWork;
    }
    expect(exposure).toBeGreaterThan(70);
    expect(exposure).toBeLessThan(120);
    expect(minimum).toBeGreaterThan(4);
    expect(cleared).toBeGreaterThan(warning + 180);
    expect(cleared).toBeLessThan(370);
    expect(work).toBeGreaterThan(6);
    expect(c.sharedLift).toBe(false);
    expect(c.pilotCue).toBe(side < 0 ? 'CHORUS · EASE LEFT' : 'CHORUS · EASE RIGHT');
  });

function carryLine(mirror: boolean, trailing: boolean, second: number, delay: number, omit?: 'wake' | 'tick') {
  const sim = new FluidSimEngine(29275);
  const enc = region('grand_harmonic');
  const p = spawn('grand_harmonic');
  const w = wingSpawn(p, 'grand_harmonic');
  if (mirror) w.pos.x = p.pos.x - 18;
  if (trailing) w.pos.z = p.pos.z - 32;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [p, w] });
  const [lead, wing] = sim.aircraft;
  const c = lead.flight!.chorus = new ChorusFlight(trailing ? 'reverse' : 'practice', 'grand_harmonic');
  c.joined = true;
  const follower = trailing ? lead : wing;
  const signal = 'CARRY · ' + (mirror ? 'A' : 'D');
  let offered = 0, start = 0, held = 0, work = 0, total = 0, rests = 0, peak = 0, interrupted = false;
  for (let i = 0; i < 2300; i++) {
    const bank = i < (trailing ? 22 : 40) || (offered > 0 && i >= start && i < start + second);
    const inputs = { player: { ...trim, rollLeft: bank && mirror, rollRight: bank && !mirror } };
    chorusInputs(sim, inputs);
    if (omit === 'tick' && held === 210 && !interrupted) {
      resetVelvet(c);
      interrupted = true;
    }
    chorusStep(sim, sim.step(inputs));
    if (!offered && c.pilotCue.startsWith(signal)) {
      expect(c.sharedLift).toBe(true);
      expect(c.wingmate.carry?.work).toBe(0);
      offered = i + 1;
      start = offered + delay;
      if (omit === 'wake') {
        const emit = sim.flowField.emitVortexSegment.bind(sim.flowField);
        sim.flowField.emitVortexSegment = (...args) => { if (args[0] !== 'player') emit(...args); };
      }
    }
    if (!offered) continue;
    const budget = follower.aero.energyBudget!;
    total += budget.wakeWork;
    if (c.wingmate.resting) rests++;
    const carry = c.wingmate.carry;
    if (!carry?.ticks) {
      held = work = 0;
      continue;
    }
    held++;
    peak = Math.max(peak, held);
    work += budget.wakeWork;
    if (carry.earned) {
      expect(held).toBe(carry.ticks);
      expect(work).toBeCloseTo(carry.work, 8);
      expect(c.wingmate.rapport).toBe(1);
      break;
    }
  }
  expect(c.sharedLift).toBe(true);
  expect(offered).toBeGreaterThan(850);
  return { c, held, work, total, rests, peak, interrupted };
}

it.each([[false, false, 36, 60], [true, false, 36, 120], [false, true, 27, 62], [true, true, 30, 35]] as const)(
  'earns a fresh sustained interval after a second correction (mirror %s, trailing %s)',
  (mirror, trailing, duration, delay) => {
    const { c, held, work } = carryLine(mirror, trailing, duration, delay);
    expect(c.wingmate.carry?.earned).toBe(true);
    expect(held).toBeGreaterThanOrEqual(300);
    expect(work).toBeGreaterThanOrEqual(4.9);
    expect(wakeProgress(c)).toBe(' · CARRY');
  }, 30000);

it('keeps the first lift from paying for a passive, interrupted or unsupported second line', () => {
  const idle = carryLine(false, false, 0, 60);
  const interrupted = carryLine(false, false, 36, 60, 'tick');
  const hidden = carryLine(false, false, 36, 60, 'wake');
  expect(interrupted.interrupted).toBe(true);
  expect(interrupted.peak).toBe(210);
  for (const run of [idle, interrupted, hidden]) expect(run.c.wingmate.carry?.earned).toBeFalsy();
  expect(interrupted.total).toBeGreaterThan(hidden.total + 10);
  expect(interrupted.rests).toBeGreaterThan(hidden.rests + 120);
}, 60000);
