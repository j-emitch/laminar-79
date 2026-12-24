import { lyraApproach, plotApproach } from '../src/sim/highOrbit';
import { orbitalContact } from '../src/sim/orbitalContact';
import { FlightKeys } from '../src/sim/flightKeys';
import { expect, it } from 'vitest';
import { region, transfer } from '../src/campaign/expedition';
import { CHORUS, chorusInputs, chorusStep, ChorusFlight, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { type CraftSpawnConfig, FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { vAdd, vAddScaled, vDot, vLen, vScale, vSub, vec3, bodyAxes, qFromAxisAngle, qMul } from '../src/sim/math';
import type { CraftTierId, RawKeyState } from '../src/sim/types';

function launch(tier: CraftTierId = 'sol_drifter', speed = 80, lyra = false) {
  const sim = new FluidSimEngine(1979);
  const world = 'roche_slingshot';
  const p: CraftSpawnConfig = {
    id: 'player', name: 'Pilot', isPlayer: true, tier, pos: vec3(0, 1550, 300), vel: vec3(0, 0, -speed),
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  const wing = wingSpawn(p, world);
  if (lyra) lyraApproach(p, wing);
  sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [p, wing] });
  const c = new ChorusFlight('practice', world);
  c.lyraChallenge = lyra;
  flightOf(sim.getPlayer()!).chorus = c;
  const step = (input: Partial<RawKeyState>) => {
    const keys = { player: { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, ...input } };
    chorusInputs(sim, keys);
    chorusStep(sim, sim.step(keys));
  };
  return { c, sim, step };
}

it.each([['sol_drifter', 80], ['stardust', 94]] as const)(
  'intercepts on %s with a braking burn, remains in formation and crosses to Sahara', (tier, speed) => {
    const { c, sim, step } = launch(tier, speed);
    const p = sim.getPlayer()!;
    const wing = sim.aircraft[1];
    let hold = 0;
    let minGap = Infinity;
    for (let i = 0; i < 120 * 40; i++) {
      const t = i / 120;
      step({ signature: t < 19, throttleDown: t >= 9.5 && t < 10, pitchDown: t > 28 && t < 28.4 });
      if (c.matchedSeconds > 0 && hold < 600) {
        hold++;
        if (hold < 600) expect(c.joined).toBe(false);
      }
      minGap = Math.min(minGap, c.range);
      if (p.flight?.transit === 1) break;
    }
    expect(hold).toBe(600);
    expect(minGap).toBeGreaterThan(12);
    expect(c.joined).toBe(true);
    expect(sim.getEnemies()).toEqual([]);
    expect(c.pairedTransfers).toBe(0);
    for (const a of [p, wing]) {
      const factor = a.isPlayer ? 0.19 : 0.41;
      a._propulsion!.boostOverheated = true;
      a._propulsion!.boostCharge = factor;
      flightOf(a).reserve = factor;
      a._physiology!.cerebralPerfusion = factor + 0.3;
    }
    const snapshot = structuredClone([p, wing]);
    const separation = vSub(wing.pos, p.pos);
    expect(transfer(sim)?.id).toBe('grand_harmonic');
    expect(c.pairedTransfers).toBe(1);
    expect(sim.aircraft.map(a => a.id)).toEqual(['player', CHORUS]);
    sim.aircraft.forEach((a, index) => {
      const old = snapshot[index];
      expect(a).toMatchObject({ vel: old.vel, quat: old.quat, omega: old.omega,
        _propulsion: old._propulsion, _physiology: old._physiology, harmony: old.harmony,
        controls: old.controls, flight: { reserve: old.flight!.reserve, world: 'grand_harmonic' } });
    });
    expect(vLen(vSub(separation, vSub(sim.aircraft[1].pos, sim.aircraft[0].pos)))).toBeLessThan(1e-9);
    for (let i = 0; i < 120 * 14 && sim.aircraft.some(a => a.pos.y >= 1150); i++) {
      step({ pitchDown: i < 45 });
    }
    for (const a of sim.aircraft) {
      expect(a.pos.y).toBeLessThan(1150);
      expect(a.flowSample.density).toBeGreaterThan(0);
    }
  }, 30000);

it('does not bank an unbraked flyby, then recovers from behind without restarting', () => {
  const { c, step, sim } = launch();
  // The old straight tracks still intersect to sub-metre precision.
  // Fly those tracks independently with no crew or collision solver.
  const free = launch().sim;
  free.getPlayer()!.flight!.chorus = undefined;
  const coast = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, jets: vec3() };
  let nearest = Infinity;
  let actual = Infinity;
  let projected = Infinity;
  let passTick = 0;
  const plots: { gap: number; at: number }[] = [];
  let counterthrust = 0;
  let maxHold = 0;
  let work = 0;
  for (let i = 0; i < 23 * 120; i++) {
    free.step({ player: coast, [CHORUS]: coast });
    nearest = Math.min(nearest, vLen(vSub(free.aircraft[1].pos, free.aircraft[0].pos)));
    step({ signature: true });
    if (sim.tickCount === 1200) {
      // Keep the former point-trajectory control separate. A live rim
      // warning stops at physical contact before centres coincide.
      const point = new ChorusFlight('practice', 'roche_slingshot');
      const [p, w] = sim.aircraft;
      plotApproach(point, sim.gravity, sim.simTime, { ...p, wingspan: 0 }, { ...w, wingspan: 0 }, true);
      projected = point.missM;
      expect(point.orbitStruck).toBe(false);
      expect(c.missM).toBeCloseTo((p.wingspan + w.wingspan) / 2, 8);
      expect(c.interceptSec).toBeLessThan(point.interceptSec);
      expect(c.orbitReport).toContain('RIM HIT IN 5.0S');
    }
    if (c.breakaway?.ticks === 1 || sim.tickCount === 1680) {
      plots.push({ gap: c.missM, at: sim.tickCount + c.interceptSec * 120 });
      if (sim.tickCount === 1680) expect(c.orbitReport).toContain('PASS 14M IN 2.2S');
    }
    if (c.range < actual) passTick = sim.tickCount;
    actual = Math.min(actual, c.range);
    maxHold = Math.max(maxHold, c.matchedSeconds);
    work += Math.abs(sim.aircraft[1].aero.energyBudget!.constraints);
    counterthrust += Math.abs(sim.aircraft[1].aero.energyBudget!.thrust);
  }
  expect(nearest).toBeLessThan(1);
  expect(projected).toBeLessThan(1);
  expect(plots.length).toBe(2);
  for (const plot of plots) {
    expect(Math.abs(actual - plot.gap)).toBeLessThan(0.01);
    expect(plot.at).toBeCloseTo(passTick, 6);
  }
  expect(actual).toBeGreaterThan(12);
  expect(actual).toBeLessThan(16);
  expect(maxHold).toBe(0);
  expect(counterthrust).toBeGreaterThan(40);
  expect(work).toBe(0);
  expect(Math.abs(sim.aircraft[1].vel.x)).toBeLessThan(0.05);
  expect(c.joined).toBe(false);
  expect(c.ahead).toBeLessThan(-50);
  expect(c.burnAhead).toBeLessThan(0);
  for (let i = 0; i < 61; i++) step({ signature: true, throttleDown: true });
  for (let i = 0; i < 600; i++) step({ signature: true });
  expect(c.joined).toBe(true);
}, 15000);

it.each([[0, 8, true], [-4, 10, false], [4, 13, false]] as const)(
  'tracks committed sidestep from %i m at %i m/s closing through the opening range, boost %s',
  (x, speed, boost) => {
    const { c, sim, step } = launch();
    const [p, w] = sim.aircraft;
    w.pos.x += x;
    w.vel.z = p.vel.z + speed;
    let nearest = Infinity;
    let when = 0;
    let burn = 0;
    let live = 0;
    const plots: { tick: number; gap: number; at: number }[] = [];
    for (let i = 1; i <= 2000; ++i) {
      step({ signature: !boost, boost });
      if (c.breakaway) {
        // Sampling a dozen seconds into the future cannot consume a
        // single tick of the live pilot's nozzle command.
        if (c.breakaway.ticks !== ++burn) throw Error('prediction changed the live burn');
        if (burn === 1 || !(i % 12)) plots.push({ tick: i, gap: c.missM, at: i + c.interceptSec * 120 });
      }
      if (c.range < nearest) {
        nearest = c.range;
        when = i;
      }
      if (i > when + 12) {
        expect(c.orbitReport).toContain('RANGE ' + Math.round(c.range) + 'M NOW');
        if (i % 12 && ++live === 80) break;
      }
    }
    const incomingPlots = plots.filter(plot => plot.tick < when);
    expect(incomingPlots.length).toBeGreaterThan(10);
    for (const plot of incomingPlots) {
      expect(Math.abs(nearest - plot.gap)).toBeLessThan(0.01);
      expect(Math.abs(when - plot.at)).toBeLessThanOrEqual(1);
    }
    expect(live).toBe(80);
    expect(c.joined || c.orbitStruck).toBe(false);
  }, 15000);

// Fire forward jets, then pursue Velvet's evasive sidestep. Releasing
// the stick at tick 350 leaves both saucers on inertial tracks.
function chase(tier: CraftTierId, lateralTicks: number, until: number) {
  const flight = launch(tier);
  const { step, c } = flight;
  let start = 0;
  for (let i = 0; i < until; ++i) {
    if (c.breakaway && !start) start = i;
    step({ signature: true, throttleUp: i < 350, yawRight: !!start && i < start + lateralTicks });
  }
  expect(start).toBeGreaterThan(0);
  return flight;
}

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'terminates the %s plot at the swept impact tick and discards post-contact Lyra readings', tier => {
    const { c, sim, step } = chase(tier, 70, 360);
    const [p, w] = sim.aircraft;
    expect(c.orbitReport).toBe('RIM HIT IN 0.5S · BEND 0.0M/S');
    expect(c.orbitCue).toBe('EVADE · SPACE + Q');
    expect(c.interceptSec).toBe(c.horizonSec);
    expect(c.interceptSec).toBeGreaterThan(0.46);
    expect(c.interceptSec).toBeLessThan(0.49);
    expect(c.missM).toBeCloseTo((p.wingspan + w.wingspan) / 2, 9);
    const firstImpact = sim.tickCount + Math.ceil(c.interceptSec * 120);
    while (sim.tickCount < firstImpact - 1) step({ signature: true });
    expect(c.orbitStruck).toBe(false);
    expect(c.orbitReport).toContain('RIM HIT NOW');
    step({ signature: true });
    expect(c.orbitStruck).toBe(true);
    expect(c.orbitCue).toContain('CONTACT');
    expect(c.orbitReport).not.toContain('RIM HIT');
    expect(c.matchedSeconds).toBe(0);
  });

it('distinguishes a 16 cm rim clearance from a strike when pursuing the same break', () => {
  const { c, step } = chase('sol_drifter', 8, 360);
  const predicted = c.missM;
  expect(c.orbitReport).toContain('PASS 10M IN 0.6S');
  let closest = Infinity;
  for (let i = 0; i < 120; ++i) {
    step({ signature: true });
    closest = Math.min(closest, c.range);
    expect(c.orbitStruck).toBe(false);
    expect(c.orbitReport).not.toContain('RIM HIT');
  }
  expect(closest - 9.7).toBeCloseTo(0.165, 3);
  expect(predicted).toBeCloseTo(closest, 3);
});

it('flies the rim warning at four cues per second and recovers a clean joint hold', () => {
  const { c, step } = chase('sol_drifter', 70, 270);
  expect(c.orbitCue).toBe('EVADE · SPACE + Q');
  let closest = Infinity;
  let command = jetCommand('');
  for (let i = 0; i < 1800 && !c.joined; ++i) {
    if (i % 30 === 0) command = jetCommand(c.orbitCue);
    step(command);
    closest = Math.min(closest, c.range);
    if (c.orbitStruck) throw Error('collision during escape');
  }
  expect(closest).toBeGreaterThan(12);
  expect(c.matchedSeconds).toBe(5);
  expect(c.joined).toBe(true);
});

// Aim at the other rim halfway through the very next fixed step.
function incoming(x: number, y: number, closure: number) {
  const flight = launch();
  const [p, w] = flight.sim.aircraft;
  const radius = (p.wingspan + w.wingspan) / 2;
  const offset = vec3(x, y, -Math.sqrt(radius ** 2 - x ** 2 - y ** 2));
  w.pos = vAdd(p.pos, offset);
  w.pos.z -= closure / 240;
  w.prevPos = { ...w.pos };
  w.vel.z = p.vel.z + closure;
  return { ...flight, p, w, radius, normal: vScale(offset, 1 / radius) };
}

it.each([[4, 3, 48], [-4, -3, 48], [0, 0, 72]])(
  'exchanges rim momentum at (%i, %i), %i m/s and recovers through the jets', (x, y, closure) => {
    const { p, w, c, sim, step, normal, radius } = incoming(x, y, closure);
    const free = incoming(x, y, closure);
    const keys = { player: { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, signature: true } };
    chorusInputs(free.sim, keys);
    free.p.flight!.chorus = undefined;
    free.sim.step(keys);
    step({ signature: true });
    const dp = vSub(p.vel, free.p.vel), dw = vSub(w.vel, free.w.vel);
    const approach = -normal.z * closure;
    const lost = 0.5 * (1 - 0.42 ** 2) * approach ** 2 / (1 / p.mass + 1 / w.mass);
    const work = (a: typeof p) => a.mass * a.aero.energyBudget!.constraints;
    expect(work(p) + work(w)).toBeCloseTo(-lost, 5);
    expect(vLen(vAddScaled(vScale(dp, p.mass), dw, w.mass))).toBeLessThan(1e-7);
    expect(vLen(vAddScaled(vSub(dw, dp), normal, -1.42 * approach))).toBeLessThan(1e-8);
    expect(c.range).toBeGreaterThan(radius);
    for (const [body, unimpeded, dv] of [[p, free.p, dp], [w, free.w, dw]] as const) {
      expect(vLen(vSub(body.pos, vAddScaled(unimpeded.pos, dv, 1 / 240)))).toBeLessThan(1e-8);
      const e = body.aero.energyBudget!;
      expect(e.kineticDelta).toBeCloseTo(e.gravity + e.thrust + e.constraints, 7);
      if (y) {
        const hull = body.flight!.hullG;
        expect(Math.abs(hull)).toBeGreaterThan(100);
        expect(Math.sign(body.flight!.seatShockG!)).toBe(Math.sign(hull));
        expect(Math.abs(body.flight!.pilotG)).toBeLessThan(10);
      }
    }
    expect(c.pairReady).toBe(false);
    expect(c.orbitCue).toContain('CONTACT');
    let command = jetCommand('');
    for (let i = 1; i < 15 * 120 && !c.joined; ++i) {
      if (i >= 60 && !(i % 30)) command = jetCommand(c.orbitCue);
      step(command);
    }
    expect(sim.tickCount).toBeGreaterThan(600);
    expect(c.joined).toBe(true);
    expect(c.matchedSeconds).toBe(5);
  }, 15000);

it('does not accept a slow rebound as a voluntary match', () => {
  const { step, c } = incoming(0, 0, 5);
  for (let i = 0; i < 1200; ++i) step({ signature: true });
  expect(c.relativeSpeed).toBeLessThan(3);
  expect(c.range).toBeGreaterThan(20);
  expect(c.range).toBeLessThan(75);
  expect(c.matchedSeconds).toBe(0);
  expect(c.pairReady).toBe(false);
  expect(c.joined).toBe(false);
  expect(c.orbitCue).toContain('CONTACT');
});

it('sweeps a fast crossing but ignores a clear pass, receding vessels and atmospheric flight', () => {
  const { p, w, radius } = incoming(0, 0, 5400);
  expect(orbitalContact(p, w, 1 / 120)?.time).toBeCloseTo(1 / 240, 10);
  w.pos.x = radius + 0.01;
  expect(orbitalContact(p, w, 1 / 120)).toBeUndefined();
  w.pos.x = 0;
  w.vel.z = -100;
  expect(orbitalContact(p, w, 1 / 120)).toBeUndefined();
  w.vel.z = 5300;
  w.pos.y = p.pos.y = 900;
  expect(orbitalContact(p, w, 1 / 120)).toBeUndefined();
});

it('can yaw through ninety degrees at idle without redirecting the velocity vector', () => {
  const { sim, c, step } = launch();
  const p = sim.getPlayer()!;
  for (let i = 0; i < 480; i++) step({ throttleCut: true });
  const start = { ...p.vel };
  for (let i = 0; i < 330; i++) step({ yawRight: true });
  expect(bodyAxes(p.quat).forward.x).toBeGreaterThan(0.9);
  expect(p.vel.x).toBeCloseTo(start.x, 5);
  expect(p.vel.z).toBeCloseTo(start.z, 5);
  expect(p.vel.y).toBeLessThan(start.y);
  expect(p.aero.energyBudget!.thrust).toBe(0);
  expect(c.joined).toBe(false);
});

it('rejects a stale transfer if the wing pilot breaks away, blacks out or is absent', () => {
  const { sim, c } = launch();
  const wing = sim.aircraft[1];
  const f = flightOf(sim.getPlayer()!);
  c.joined = true;
  f.destination = 'grand_harmonic';
  for (const action of [
    () => { wing.vel.x = 90; },
    () => { wing.vel.x = 0; wing.aero.glocActive = true; },
    () => { sim.aircraft.pop(); },
  ]) {
    action();
    f.transit = 1;
    expect(transfer(sim)).toBeNull();
    expect(f.transit).toBeLessThan(1);
    expect(c.pairedTransfers).toBe(0);
  }
});

it('displays passage readiness only while the second pilot meets the actual gate', () => {
  const { sim, c, step } = launch();
  c.joined = true;
  step({ signature: true });
  expect(c.pairReady).toBe(true);
  const wing = sim.aircraft[1];
  wing.vel.x = 30;
  step({ signature: true });
  expect(c.pairReady).toBe(false);
  wing.vel.x = 0;
  step({ signature: true });
  expect(c.pairReady).toBe(true);
  sim.aircraft.pop();
  step({ signature: true });
  expect(c.pairReady).toBe(false);
});

it('uses a common translation for a distant re-entry after a missed passage', () => {
  const { sim, c, step } = launch();
  c.joined = true;
  for (const a of sim.aircraft) {
    a.pos.z += 9000;
    a.pos.y = 1200.05;
    a.vel.y = -20;
  }
  const offset = vSub(sim.aircraft[1].pos, sim.aircraft[0].pos);
  step({});
  expect(Math.abs(sim.aircraft[0].pos.z)).toBeLessThan(3300);
  expect(vLen(vSub(vSub(sim.aircraft[1].pos, sim.aircraft[0].pos), offset))).toBeLessThan(0.1);
});

it('lets a braked 31 m/s Pelagia arrival catch a moving contact, with all of Orion to retry', () => {
  const { sim, c, step } = launch();
  const world = 'twin_mirrors';
  sim.initWorld({ ...region(world), encounterId: world, expedition: true, spawns: [{
    id: 'player', name: 'Pilot', tier: 'sol_drifter', isPlayer: true,
    upgrades: sim.getPlayer()!.upgrades, pos: vec3(-120, 1388, -2600), vel: vec3(-0.638, -6.0765, -30.8463),
  }] });
  const f = flightOf(sim.getPlayer()!);
  f.destination = 'roche_slingshot';
  f.chorus = c;
  c.recorder = true;
  f.transit = 1;
  expect(transfer(sim)?.id).toBe('roche_slingshot');
  expect(vLen(sim.aircraft[1].vel)).toBeCloseTo(42);
  for (let i = 0; i < 3600 && !c.joined; i++) {
    step({ signature: true, throttleUp: c.burnAhead > 1.4, throttleDown: c.burnAhead < -1.4,
      yawLeft: c.burnRight < -1.4, yawRight: c.burnRight > 1.4, pitchUp: c.burnUp > 1.4, pitchDown: c.burnUp < -1.4 });
  }
  expect(c.joined).toBe(true);
}, 15000);

it('calls for a roll release during a velocity match and times every tick from settling', () => {
  const { c, sim, step } = launch();
  const p = sim.getPlayer()!;
  for (let i = 0; i < 1640; ++i) step({ signature: true, throttleDown: i >= 1140 && i < 1200 });
  expect(c.matchedSeconds).toBeGreaterThan(3.8);
  let blocked = 0;
  let settled = 0;
  while (sim.tickCount < 2500 && !c.joined) {
    step({ signature: true, rollRight: sim.tickCount < 1730 });
    if (vLen(p.omega) > 0.45) {
      ++blocked;
      expect(c.range).toBeCloseTo(52.03, 2);
      expect(c.relativeSpeed).toBeLessThan(0.01);
      expect(c.matchedSeconds).toBe(0);
      expect(c.orbitCue).toBe('EASE ROLL · ≤0.45RAD/S');
    } else if (blocked) {
      ++settled;
      if (settled < 600) {
        expect(c.joined).toBe(false);
        expect(c.orbitCue).toBe('HOLD · ' + (Math.floor(settled / 12) / 10).toFixed(1) + ' / 5 S');
      }
    }
  }
  expect(blocked).toBeGreaterThan(85);
  expect(settled).toBe(600);
  expect(c.joined).toBe(true);
}, 15000);

it('explains combined rotation and fractional misses without changing the match gates', () => {
  function observe(omega = vec3(), range = 52, speed = 0) {
    const { c, sim, step } = launch();
    const [p, w] = sim.aircraft;
    w.pos.z = p.pos.z - range;
    w.vel.z = p.vel.z - speed;
    p.omega = omega;
    step({ signature: true });
    return c;
  }
  expect(observe(vec3(0.5, 0, 0)).orbitCue).toContain('EASE PITCH');
  expect(observe(vec3(0, -0.5, 0)).orbitCue).toContain('EASE YAW');
  expect(observe(vec3(0, 0, -0.5)).orbitCue).toContain('EASE ROLL');
  expect(observe(vec3(0.32, 0.32, 0.32)).orbitCue).toContain('EASE SPIN');
  expect(observe(vec3(0.44, 0, 0)).matchedSeconds).toBeCloseTo(1 / 120, 8);
  expect(observe(vec3(), 75.01).orbitCue).toContain('>75M');
  expect(observe(vec3(), 15.99).orbitCue).toContain('BREAK');
  expect(observe(vec3(), 52, 3.001).orbitCue).toContain('>3 M/S');
  expect(observe(vec3(), 52, 2.999).matchedSeconds).toBeCloseTo(1 / 120, 8);
});

it('requires a fresh five seconds after the browser drops time', () => {
  const { c, step } = launch();
  for (let i = 0; i < 1750; i++) step({ signature: true, throttleDown: i >= 1140 && i < 1200 });
  expect(c.matchedSeconds).toBeGreaterThan(4.7);
  c.lastOrbitTick = -1;
  for (let i = 0; i < 599; i++) step({ signature: true });
  expect(c.matchedSeconds).toBeCloseTo(599 / 120, 8);
  expect(c.orbitCue).toBe('HOLD · 4.9 / 5 S');
  expect(c.joined).toBe(false);
  step({ signature: true });
  expect(c.joined).toBe(true);
}, 15000);

it('plots a real gravity turn around Lyra and reacquires the moving contact', () => {
  const { sim, c, step } = launch();
  let predicted = 0;
  let predictedDrift = 0;
  let closest = Infinity;
  let grip = 0;
  let scripted = 0;
  for (let i = 0; i < 55 * 120 && !c.joined; i++) {
    const t = i / 120;
    step(t < 15
      ? { signature: true, yawRight: t < 3.5, yawLeft: t >= 12 }
      : { signature: true, throttleUp: c.burnAhead > 1.4, throttleDown: c.burnAhead < -1.4,
          yawLeft: c.burnRight < -1.4, yawRight: c.burnRight > 1.4,
          pitchUp: c.burnUp > 1.4, pitchDown: c.burnUp < -1.4 });
    const player = sim.getPlayer()!;
    const moon = sim.gravity.bodies.find(a => a.id === 'lyra_79')!;
    closest = Math.min(closest, vLen(vSub(player.pos, moon.pos)) - moon.radius);
    grip += sim.gravity.sample(player.pos).accel.x / 120;
    const e = player.aero.energyBudget!;
    scripted += Math.abs(e.moonAssist) + Math.abs(e.oberthAssist) + Math.abs(e.constraints);
    if (i === 420) {
      predicted = c.lyraClearance;
      predictedDrift = c.gravityDrift.x;
    }
  }
  expect(scripted).toBe(0);
  expect(grip).toBeLessThan(-15);
  expect(Math.abs(grip + predictedDrift)).toBeLessThan(0.5);
  expect(closest).toBeGreaterThan(30);
  expect(closest).toBeLessThan(50);
  expect(Math.abs(predicted - closest)).toBeLessThan(1);
  expect(c.joined).toBe(true);
  expect(region('roche_slingshot').planetarySystem!.orbitingBodies).toHaveLength(2);
}, 30000);

it('takes the lead above the atmosphere when the exchange is active', () => {
  const { c, step } = launch();
  c.joined = c.leading = true;
  for (let i = 0; i < 1200; i++) step({ signature: true });
  expect(c.ahead).toBeGreaterThan(25);
  expect(c.ahead).toBeLessThan(43);
  expect(c.relativeSpeed).toBeLessThan(3);
}, 15000);

it.each(['KeyX', 'ShiftLeft'])('isolates repeated %s pulses from main drive until release', key => {
  const { sim, step } = launch();
  const keys = new FlightKeys();
  const p = sim.getPlayer()!;
  const lever = p.controls.throttleLever;
  keys.enqueue('Space', true, 0);
  keys.enqueue(key, true, 100);
  keys.enqueue(key, false, 150);
  keys.enqueue(key, true, 300);
  keys.enqueue('Space', false, 350);
  keys.enqueue(key, false, 410);
  for (let i = 0; i < 55; i++) {
    step(keys.sample(i * 1000 / 120, false, true));
    expect(p.controls.throttleLever).toBe(lever);
    expect(p.controls.boostRequested).toBe(false);
    if (i === 41) {
      expect(p.vel.z).toBeCloseTo(-80 + (key === 'KeyX' ? 1.6 : -1.6), 4);
    }
  }
  keys.enqueue('Space', true, 470);
  keys.enqueue('Digit0', true, 475);
  step(keys.sample(480, false, true));
  expect(p.controls.throttleLever).toBe(0);
});

it('keeps tap gestures available in solo flight, and accepts a new lever press after jets', () => {
  const keys = new FlightKeys();
  for (const mode of [false, true]) {
    keys.clear();
    keys.enqueue('Space', true, 1);
    for (const key of ['ShiftRight', 'KeyX']) {
      keys.enqueue(key, true, 10);
      keys.enqueue(key, false, 30);
      keys.enqueue(key, true, 80);
    }
    expect(keys.sample(100, false, mode)).toMatchObject({ boost: !mode, throttleCut: !mode });
    keys.enqueue('Space', false, 110);
    keys.enqueue('ShiftRight', false, 111);
    keys.enqueue('ShiftLeft', true, 130);
    expect(keys.sample(133, false, mode)).toMatchObject({ throttleUp: true, boost: !mode });
  }
});

it('updates the radio forecast during coast and clears it when the contact is lost', () => {
  const { c, sim, step } = launch();
  for (let i = 0; i < 12; i++) step({ signature: true });
  expect(c.orbitPlot).toBe('SPACE 12S');
  expect(c.orbitReport).toBe('RANGE 33M IN 12.0S · BEND 0.0M/S');
  for (let i = 0; i < 420; i++) step({ signature: true, yawRight: true });
  expect(c.orbitReport).toContain('LYRA');
  const old = c.orbitReport;
  for (let i = 0; i < 12; i++) step({ signature: true });
  expect(c.orbitReport).not.toEqual(old);
  sim.aircraft.pop();
  step({});
  expect(c.orbitReport).toBeUndefined();
  expect(c.orbitPlot).toBeUndefined();
});

it('recovers a matched east-facing Lyra pair from 17 seconds off course through reentry', () => {
  const { c, sim, step } = launch('sol_drifter', 80, true);
  const player = sim.getPlayer()!;
  for (let i = 0; i < 262; ++i) step({ throttleCut: true, yawRight: true });
  let jets = jetCommand('');
  for (let i = 0; i < 3600 && !c.joined; ++i) {
    if (i % 30 === 0) jets = jetCommand(c.orbitCue);
    step(jets);
  }
  expect(c.joined).toBe(true);
  for (let i = 0; i < 17 * 120; ++i) step({ signature: true });
  expect(c.pairReady).toBe(true);
  expect(bodyAxes(player.quat).forward.x).toBeGreaterThan(0.99);
  expect(player.vel.z).toBeLessThan(-50);
  expect(player.flight!.destination).toBeNull();
  expect(player.flight!.transit).toBe(0);
  expect(c.orbitCue).toBe('RELEASE SPACE · 000°');

  const cues = new Set<string>();
  let cue = '';
  for (let i = 0; i < 4800; ++i) {
    if (sim.getPlayer()!.flight!.transit === 1) {
      expect(c.pairReady).toBe(true);
      expect(transfer(sim)?.id).toBe('grand_harmonic');
    }
    if (i % 30 === 0) {
      cue = c.orbitCue;
      cues.add(cue);
    }
    step({ signature: cue.startsWith('SPACE +'), throttleUp: cue.includes('SHIFT'),
      yawLeft: cue.startsWith('TURN Q'), yawRight: cue.startsWith('TURN E'),
      pitchDown: cue.includes('NOSE DOWN'), pitchUp: cue.includes('NOSE UP') });
    if (c.pairedTransfers && !sim.passage.inbound) break;
  }
  for (const command of ['TURN Q · 000°', 'SHIFT · SET 55%', 'HOLD COURSE · PAIR', 'PAIR READY · NOSE DOWN']) {
    expect(cues.has(command)).toBe(true);
  }
  expect(c.pairedTransfers).toBe(1);
  expect(sim.passage.inbound).toBe(false);
  expect(c.range).toBeLessThan(140);
  for (const a of sim.aircraft) {
    expect(a.pos.y).toBeLessThan(970);
    expect(a.aero.glocActive).toBe(false);
    expect(a.flowSample.density).toBeGreaterThan(0);
  }
}, 30000);

it.each([-1, 1])('separates steering from correcting drift toward pole %i in practice', sign => {
  const { sim, step, c } = launch();
  c.joined = true;
  const p = sim.getPlayer()!;
  const course = sign < 0 ? '000°' : '180°';
  // East, just outside the 45 degree passage cone, despite |z| above .55.
  p.quat = qFromAxisAngle(vec3(0, 1, 0), -Math.PI / 2 - sign * 0.7);
  for (const a of sim.aircraft) a.vel.z = sign * 65;
  step({});
  expect(p.flight!.destination).toBeNull();
  expect(c.orbitCue).toBe((sign < 0 ? 'TURN Q · ' : 'TURN E · ') + course);
  p.quat = qFromAxisAngle(vec3(0, 1, 0), sign < 0 ? 0 : Math.PI);
  for (const a of sim.aircraft) a.vel.z = -sign * 65;
  step({ signature: true });
  expect(c.orbitCue).toBe('SPACE + SHIFT · ' + course);
  step({});
  expect(c.orbitCue).toBe('HOLD DRIVE · ' + course);
  for (const a of sim.aircraft) a.vel.z = sign * 0.5;
  step({ signature: true });
  expect(p.flight!.transit).toBeGreaterThan(0);
  expect(c.orbitCue).toBe('SPACE + SHIFT · ' + course);
  for (const a of sim.aircraft) a.vel.z = sign * 65;
  step({ signature: true });
  expect(c.orbitCue).toBe('HOLD COURSE · PAIR');
});

it('changes the turn key with inverted wings and waits for a level bank at knife edge', () => {
  const { sim, step, c } = launch();
  c.joined = true;
  const p = sim.getPlayer()!;
  const east = qFromAxisAngle(vec3(0, 1, 0), -Math.PI / 2);
  p.quat = qMul(east, qFromAxisAngle(vec3(0, 0, 1), Math.PI / 2));
  step({});
  expect(c.orbitCue).toBe('LEVEL WINGS · 000°');
  p.quat = qMul(east, qFromAxisAngle(vec3(0, 0, 1), Math.PI));
  step({});
  expect(c.orbitCue).toBe('TURN E · 000°');
  for (let i = 0; i < 360; ++i) step({ throttleCut: true, yawRight: c.orbitCue.startsWith('TURN E') });
  expect(bodyAxes(p.quat).forward.z).toBeLessThan(-0.7);
  expect(p.flight!.destination).toBe('grand_harmonic');
});

it('reserves the final dip cue for an advancing craft even at idle power', () => {
  const { sim, c, step } = launch();
  c.joined = true;
  const p = sim.getPlayer()!;
  for (let i = 0; i < 1800 && p.flight!.transit < 0.99; ++i) step({ signature: true, throttleCut: true });
  expect(p.flight!.transit).toBe(0.99);
  expect(c.orbitCue).toBe('PAIR · RELEASE SPACE');
  step({});
  expect(p.controls.throttleLever).toBe(0);
  expect(c.orbitCue).toBe('PAIR READY · NOSE DOWN');
  for (let i = 0; i < 180 && p.flight!.transit < 1; ++i) step({ pitchDown: i < 60 });
  expect(c.orbitCue).toBe('PAIR · CROSSING');
  expect(transfer(sim)?.id).toBe('grand_harmonic');
});

it('respects nose elevation and loss of station before suggesting a turn', () => {
  const { sim, c, step } = launch();
  c.joined = true;
  const p = sim.getPlayer()!;
  p.quat = qFromAxisAngle(vec3(1, 0, 0), 1.1);
  step({});
  expect(c.orbitCue).toBe('LEVEL NOSE · 000°');
  sim.aircraft[1].vel.x += 35;
  step({ signature: true });
  expect(c.orbitCue).toBe('EASE OFF · REGROUP');
});

it.each([false, true])('asks for the stick before paired pitch commands, Lyra and inverted %s', advanced => {
  const { c, sim, step } = launch('sol_drifter', 80, advanced);
  let keys = jetCommand('');
  const p = sim.getPlayer()!;
  for (let i = 0; i < 4800 && p.flight!.transit < 0.99; ++i) {
    if (advanced && !c.joined && i % 30 === 0) keys = jetCommand(c.orbitCue);
    step(c.joined ? { signature: true } : advanced ? keys :
      { signature: true, throttleDown: i >= 1140 && i < 1200 });
  }
  expect(c.joined && c.pairReady).toBe(true);
  expect(p.flight!.transit).toBe(0.99);
  expect(c.orbitCue).toBe('PAIR · RELEASE SPACE');
  const controls = new FlightKeys();
  const down = advanced ? 'KeyS' : 'KeyW';
  controls.enqueue('Space', true, 0);
  controls.enqueue(down, true, 0);
  const before = bodyAxes(p.quat).forward.y;
  for (let i = 0; i < 40; ++i) step(controls.sample(i * 1000 / 120, advanced, true));
  expect(bodyAxes(p.quat).forward.y).toBeCloseTo(before, 8);
  expect(p.vel.y).toBeLessThan(-3);
  expect(p.flight!.transit).toBe(0.99);
  expect(c.orbitCue).toBe('PAIR · RELEASE SPACE');
  controls.enqueue(down, false, 340);
  controls.enqueue('Space', false, 340);
  step(controls.sample(340, advanced, true));
  expect(c.orbitCue).toBe('PAIR READY · NOSE DOWN');
  controls.enqueue(down, true, 350);
  controls.enqueue(down, false, 665);
  for (let i = 0; i < 300 && p.flight!.transit < 1; ++i) step(controls.sample(350 + i * 1000 / 120, advanced, true));
  expect(c.orbitCue).toBe('PAIR · CROSSING');
  expect(transfer(sim)?.id).toBe('grand_harmonic');
  for (let i = 0; i < 24; ++i) step({ signature: true });
  expect(c.orbitCue).toBe('ENTRY · RELEASE SPACE');
  expect(c.orbitReport).toContain('850M');
  step({});
  expect(c.orbitCue).toBe('NOSE DOWN · 850M');
}, 20000);

it.each(['sol_drifter', 'stardust', 'velvet_saucer'] as const)(
  'flies the inbound pitch cues at six corrections per second on %s', tier => {
    const { c, sim, step } = launch(tier);
    const p = sim.getPlayer()!;
    for (let i = 0; i < 120 * 40 && p.flight?.transit !== 1; i++) {
      const t = i / 120;
      step({ signature: t < 19, throttleDown: t >= 9.5 && t < 10, pitchDown: t > 28 && t < 28.4 });
    }
    expect(transfer(sim)?.id).toBe('grand_harmonic');
    let cue = '';
    let peakRate = -Infinity;
    for (let i = 0; i < 120 * 30 && sim.passage.inbound; i++) {
      if (i % 20 === 0) cue = c.orbitCue;
      step({ pitchDown: cue.includes('NOSE DOWN'), pitchUp: cue.includes('NOSE UP') });
      if (i === 60) expect(c.orbitReport).toContain('850M');
      if (i >= 120) peakRate = Math.max(peakRate, sim.getPlayer()!.vel.y);
    }
    expect(peakRate).toBeLessThan(0);
    expect(sim.passage.inbound).toBe(false);
    expect(c.orbitReport).toBeUndefined();
    expect(sim.aircraft[1].pos.y).toBeLessThan(970);
    expect(c.range).toBeLessThan(160);
  }, 30000);

it('spaces opposite pitch cues far enough apart to fly a quarter-second stick pulse', () => {
  const { sim, c, step } = launch();
  let pitch = 0;
  let previous = 0;
  let lastCue = 0;
  let shortest = Infinity;
  let changes = 0;
  let peakBlackout = 0;
  let peakClimb = -Infinity;
  for (let i = 0; i < 50 * 120; ++i) {
    if (sim.getPlayer()!.flight!.transit === 1) expect(transfer(sim)?.id).toBe('grand_harmonic');
    const dir = c.orbitCue.includes('NOSE DOWN') ? -1 : c.orbitCue.includes('NOSE UP') ? 1 : 0;
    if (dir) {
      if (dir === -previous) shortest = Math.min(shortest, i - lastCue);
      lastCue = i;
      previous = dir;
    }
    if (i % 30 === 0 && dir !== pitch) {
      pitch = dir;
      changes++;
    }
    step({ signature: i < 2200, throttleDown: i >= 1140 && i < 1200, pitchDown: pitch < 0, pitchUp: pitch > 0 });
    if (c.pairedTransfers) {
      peakClimb = Math.max(peakClimb, sim.getPlayer()!.vel.y);
      for (const a of sim.aircraft) peakBlackout = Math.max(peakBlackout, a.aero.blackoutFactor ?? 0);
      if (!sim.passage.inbound) break;
    }
  }
  expect(c.pairedTransfers).toBe(1);
  expect(sim.passage.inbound).toBe(false);
  expect(changes).toBeGreaterThan(0);
  expect(changes).toBeLessThan(9);
  expect(shortest).toBeGreaterThan(30);
  expect(peakBlackout).toBe(0);
  expect(peakClimb).toBeLessThan(0);
  expect(c.range).toBeLessThan(140);
}, 30000);

function jetCommand(cue: string) {
  return {
    signature: true,
    yawLeft: cue.includes('+ Q'), yawRight: cue.includes('+ E'),
    throttleUp: cue.includes('+ SHIFT'), throttleDown: cue.includes('+ X'),
    pitchUp: cue.includes('LIFT'), pitchDown: cue.includes('SINK'),
  };
}

it.each([[12, 0], [120, 88]])('escapes counterpulse oscillation at 383 ms after %i ticks', (intro, right) => {
  const { c, step } = launch('stardust', 80, true);
  for (let i = 0; i < intro; ++i) step({ signature: true, yawRight: i < right });
  let previous = jetCommand('');
  let reversals = 0;
  for (let i = 0; i < 65 && !c.joined; ++i) {
    const keys = jetCommand(c.orbitCue);
    if (keys.throttleUp && previous.throttleDown || keys.throttleDown && previous.throttleUp ||
        keys.yawRight && previous.yawLeft || keys.yawLeft && previous.yawRight ||
        keys.pitchUp && previous.pitchDown || keys.pitchDown && previous.pitchUp) ++reversals;
    for (let j = 0; j < 46 && !c.joined; ++j) step(keys);
    previous = keys;
  }
  expect(reversals).toBeLessThan(6);
  expect(c.joined).toBe(true);
  expect(c.relativeSpeed).toBeLessThanOrEqual(3);
}, 15000);

it.each([false, true])('flies the Lyra offset by instrument at 4 Hz, delayed intercept %s', miss => {
  const { sim, c, step } = launch('sol_drifter', 80, true);
  const player = sim.getPlayer()!;
  const wing = sim.aircraft[1];
  const moon = sim.gravity.bodies.find(a => a.id === 'lyra_79')!;
  expect(vSub(wing.pos, player.pos)).toEqual(vec3(45, 60, -165));
  if (miss) {
    // The standard half-second pulse must not solve the high crossing.
    for (let i = 0; i < 2200; ++i) step({ signature: true, throttleDown: i >= 1140 && i < 1200 });
    expect(c.joined).toBe(false);
    expect(c.range).toBeGreaterThan(150);
    expect(c.ahead).toBeLessThan(0);
  }
  let keys = jetCommand('');
  let changes = 0;
  let clearance = Infinity;
  let turn = 0;
  let forecast = '';
  let differential = 0;
  let lift = false;
  let side = false;
  let brake = false;
  for (let i = 0; i < 30 * 120 && !c.joined; ++i) {
    if (i % 30 === 0) {
      const next = jetCommand(c.orbitCue);
      if (JSON.stringify(next) !== JSON.stringify(keys)) changes++;
      keys = next;
    }
    lift ||= keys.pitchUp;
    side ||= keys.yawRight;
    brake ||= keys.throttleDown;
    step(keys);
    if (i === 12) {
      forecast = c.orbitReport ?? '';
      differential = Math.hypot(c.gravityDrift.x, c.gravityDrift.z);
    }
    turn += sim.gravity.sample(player.pos).accel.x / 120;
    clearance = Math.min(clearance, vLen(vSub(player.pos, moon.pos)) - moon.radius);
  }
  expect(c.joined).toBe(true);
  expect(lift && side && brake).toBe(true);
  expect(c.matchedSeconds).toBe(5);
  if (!miss) {
    expect(differential).toBeCloseTo(10.34, 1);
    expect(forecast).toBe('PASS 93M IN 8.7S · LYRA 123M IN 9.4S · BEND 6.8M/S R');
    expect(clearance).toBeGreaterThan(50);
    expect(clearance).toBeLessThan(85);
    expect(turn).toBeGreaterThan(10);
    expect(changes).toBeLessThan(22);
  }
}, 30000);

it('flies out of a predicted Lyra impact and catches the moving contact on the same pass', () => {
  const { sim, c, step } = launch('sol_drifter', 80, true);
  const moon = sim.gravity.bodies.find(a => a.id === 'lyra_79')!;
  const p = sim.getPlayer()!;
  for (let i = 0; i < 144; ++i) step({ signature: true, yawRight: true });
  expect(c.orbitReport).toContain('LYRA IMPACT');
  expect(c.orbitCue).toBe('LYRA · SPACE + Q');
  let min = Infinity;
  let keys = jetCommand(c.orbitCue);
  for (let i = 0; i < 25 * 120 && !c.joined; ++i) {
    if (!(i % 30)) keys = jetCommand(c.orbitCue);
    step(keys);
    min = Math.min(min, vLen(vSub(p.pos, moon.pos)) - moon.radius);
  }
  expect(min).toBeGreaterThan(20);
  expect(c.joined).toBe(true);
}, 30000);

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'warns on the first forecast after a mixed burn on %s, before the 8 m contact shell', tier => {
    const { c, sim, step } = launch(tier, 80, true);
    const p = sim.getPlayer()!;
    for (let i = 0; i < 143; ++i) step({ signature: true, yawRight: true, pitchUp: true });
    step({ signature: true });
    expect(p.vel.y).toBeGreaterThan(12);
    expect(c.orbitReport).toContain('LYRA IMPACT');
    expect(c.orbitCue).toBe('LYRA · SPACE + Q');
    const warning = c.lyraIn;
    expect(warning).toBeGreaterThan(8);
    for (let i = 1; i <= 10 * 120; ++i) {
      // Deliberately ignore the escape cue. Keep the trim manifold centred.
      step({ signature: true });
      if (p.aero.energyBudget!.constraints < -1000) {
        expect(sim.tickCount).toBe(1122);
        expect(Math.abs(i / 120 - warning)).toBeLessThan(1 / 120);
        return;
      }
    }
    throw Error('predicted Lyra contact did not occur');
  }, 15000);

it.each([
  [195, 195, 8.275], [301, 288, 8.575], [0, 195, 8.275], [183, 183, 0],
])('limits the relative plot at a Lyra strike by either craft, x = %i / %i', (pilotX, wingX, impact) => {
  const { sim, c, step } = launch();
  const [p, w] = sim.aircraft;
  p.pos.x = p.prevPos.x = pilotX;
  w.pos.x = w.prevPos.x = wingX;
  for (let i = 0; i < 12; ++i) step({ signature: true });
  const { missM, playerBend, interceptSec } = c;
  if (impact) {
    expect(c.orbitReport).toContain('LYRA WING HIT IN ' + impact.toFixed(1) + 'S');
    expect(c.wingHitIn).toBeCloseTo(impact, 7);
    expect(c.horizonSec).toBe(c.wingHitIn);
    if (pilotX === 0) expect(c.lyraClearance).toBeGreaterThan(185);
  } else {
    expect(c.wingHitIn).toBeUndefined();
    expect(c.orbitReport).not.toContain('HIT');
    expect(c.horizonSec).toBe(12);
  }
  const initial = p.vel.x;
  let miss = Infinity;
  let time = 0;
  let wingImpact = 0;
  for (let i = 1; i <= 1440; ++i) {
    step({ signature: true });
    if (c.range < miss) {
      miss = c.range;
      time = i / 120;
    }
    if (w.aero.energyBudget!.constraints < -1) {
      wingImpact = i / 120;
      break;
    }
  }
  expect(wingImpact).toBeCloseTo(impact, 7);
  expect(Math.abs(missM - miss)).toBeLessThan(0.1);
  expect(Math.abs(interceptSec - time)).toBeLessThan(0.05);
  expect(playerBend).toBeCloseTo(p.vel.x - initial, 2);
  expect(c.wingHitIn).toBeUndefined();
  expect(c.orbitReport).not.toContain('WING HIT');
  expect(c.joined).toBe(false);
}, 15000);

it.each([
  ['sol_drifter', 121, false, 80, 1550],
  ['stardust', 109, true, 94, 1550],
  ['velvet_saucer', 87, false, 80, 1280],
] as const)('plots trimmed Lyra clearance and the moving pass on %s at %i ticks', (tier, duration, climb, speed, y) => {
  const { sim, c, step } = launch(tier, speed, true);
  const p = sim.getPlayer()!;
  const w = sim.aircraft[1];
  p.pos.y = p.prevPos.y = y;
  w.pos.y = w.prevPos.y = y + 60;
  const lyra = sim.gravity.bodies.find(b => b.id === 'lyra_79')!;
  for (let i = 0; i < duration; ++i) step({ signature: true, yawRight: true, pitchUp: climb, pitchDown: !climb });
  while (sim.tickCount % 12) step({ signature: true });
  const { lyraClearance, lyraIn, missM, interceptSec } = c;
  expect(c.orbitReport).not.toContain('IMPACT');
  let clearance = Infinity;
  let miss = Infinity;
  let passTime = 0;
  let closest = 0;
  for (let i = 1; i <= 12 * 120; ++i) {
    step({ signature: true });
    const gap = vLen(vSub(p.pos, lyra.pos)) - lyra.radius;
    if (gap < clearance) {
      clearance = gap;
      closest = i / 120;
    }
    if (c.range < miss) {
      miss = c.range;
      passTime = i / 120;
    }
  }
  expect(clearance).toBeGreaterThan(8);
  if (duration === 121) expect(clearance).toBeLessThan(10);
  if (y === 1280) expect(w.pos.y).toBeGreaterThan(1390);
  expect(Math.abs(lyraClearance - clearance)).toBeLessThan(0.2);
  expect(Math.abs(lyraIn - closest)).toBeLessThan(0.05);
  expect(Math.abs(missM - miss)).toBeLessThan(0.2);
  expect(Math.abs(interceptSec - passTime)).toBeLessThan(0.05);
}, 15000);

it.each([
  [120, false, 'PASS 72M IN 8.4S · LYRA 8.8M IN 8.7S · BEND 17.9M/S R'],
  [120, true, 'PASS 72M IN 8.4S · LYRA 8.8M IN 8.7S · BEND 17.9M/S L'],
  [360, false, 'PASS 123M IN 1.3S · LYRA 87M IN 6.4S · BEND 13.9M/S L'],
] as const)('reports the pilot’s own lateral turn after %i jet ticks, facing aft %s', (ticks, aft, expected) => {
  const { c, sim, step } = launch('sol_drifter', 80, true);
  const p = sim.getPlayer()!;
  const w = sim.aircraft[1];
  if (aft) p.quat = qFromAxisAngle(vec3(0, 1, 0), Math.PI);
  for (let i = 0; i < ticks; ++i) step({ signature: true, yawLeft: aft, yawRight: !aft });
  expect(c.orbitReport).toBe(expected);
  const { playerBend, gravityDrift, missM, lyraClearance } = c;
  const { right } = bodyAxes(p.quat);
  const start = p.vel.x;
  const relative = w.vel.x - p.vel.x;
  const moon = sim.gravity.bodies.find(b => b.id === 'lyra_79')!;
  let miss = Infinity;
  let clearance = Infinity;
  for (let i = 0; i < 12 * 120; ++i) {
    step({ signature: true });
    miss = Math.min(miss, c.range);
    clearance = Math.min(clearance, vLen(vSub(p.pos, moon.pos)) - moon.radius);
  }
  expect(playerBend).toBeCloseTo((p.vel.x - start) * right.x, 2);
  expect(gravityDrift.x).toBeCloseTo(w.vel.x - p.vel.x - relative, 2);
  expect(Math.abs(gravityDrift.x - playerBend)).toBeGreaterThan(10);
  expect(missM).toBeCloseTo(miss, 1);
  expect(lyraClearance).toBeCloseTo(clearance, 1);
}, 15000);

it('keeps the Lyra escape above a competing station hold and retains both predicted times', () => {
  const { c, sim, step } = launch('sol_drifter', 80, true);
  for (let i = 0; i < 144; ++i) step({ signature: true, yawRight: true });
  expect(c.orbitReport).toBe('PASS 83M IN 7.7S · LYRA IMPACT IN 8.0S · BEND 5.1M/S R');
  const p = sim.getPlayer()!;
  const w = sim.aircraft[1];
  w.pos = { ...p.pos, x: p.pos.x - 45 };
  w.vel = { ...p.vel };
  for (let i = 0; i < 12; ++i) step({ signature: true });
  expect(c.matchedSeconds).toBeCloseTo(0.1);
  expect(c.orbitReport).toContain('LYRA IMPACT');
  expect(c.orbitCue).toBe('LYRA · SPACE + Q');
});

it.each([
  ['sol_drifter', false, false, 'DRIVE 12S'],
  ['sol_drifter', true, false, 'SPACE 12S'],
  ['sol_drifter', false, true, 'BOOST 12S'],
  ['velvet_saucer', false, true, 'BOOST 12S'],
  ['stardust', false, false, 'DRIVE 12S'],
] as const)('plots the actual %s approach using jets %s and boost %s', (tier, signature, boost, label) => {
  const { c, sim, step } = launch(tier, 80, true);
  const p = sim.getPlayer()!;
  const moon = sim.gravity.bodies.find(body => body.id === 'lyra_79')!;
  for (let i = 0; i < 120; ++i) step({ signature, boost });
  const { missM, interceptSec, lyraClearance, lyraIn, playerBend } = c;
  expect(c.orbitPlot).toBe(label);
  if (!signature && !boost) expect(c.orbitReport).toBe('PASS 81M IN 3.7S · LYRA 108M IN 6.1S · BEND 0.0M/S');
  if (boost) expect(p._propulsion!.boostCharge).toBeGreaterThan(0.25);
  const vx = p.vel.x;
  let miss = Infinity;
  let gap = Infinity;
  let contactTime = 0;
  let moonTime = 0;
  for (let i = 1; i <= 1440; ++i) {
    step({ signature, boost });
    if (c.range < miss) {
      miss = c.range;
      contactTime = i / 120;
    }
    const clearance = vLen(vSub(p.pos, moon.pos)) - moon.radius;
    if (clearance < gap) {
      gap = clearance;
      moonTime = i / 120;
    }
  }
  expect(Math.abs(interceptSec - contactTime)).toBeLessThan(0.05);
  expect(Math.abs(lyraIn - moonTime)).toBeLessThan(0.06);
  expect(Math.abs(missM - miss)).toBeLessThan(0.2);
  expect(Math.abs(lyraClearance - gap)).toBeLessThan(0.2);
  expect(Math.abs(playerBend - (p.vel.x - vx))).toBeLessThan(0.05);
}, 20000);

it('marks closing and opening endpoints as ranges and refreshes a drive change in one tick', () => {
  const { sim, step, c } = launch();
  for (let i = 0; i < 120; ++i) step({ signature: true });
  expect(c.orbitReport).toBe('RANGE 26M IN 12.0S · BEND 0.0M/S');
  step({});
  expect(c.orbitPlot).toBe('DRIVE 4.4S');
  expect(c.orbitReport).toBe('RIM HIT IN 4.4S · BEND 0.0M/S');
  step({ throttleCut: true });
  expect(c.orbitPlot).toMatch(/^IDLE /);
  expect(c.orbitReport).toBe('PASS 90M IN 3.8S · BEND 0.0M/S');
  expect(c.horizonSec).toBeLessThan(12);
  step({ signature: true });
  expect(c.orbitPlot).toBe('SPACE 12S');
  expect(c.orbitReport).toMatch(/^RANGE /);
  for (let i = 0; i < 120 * 6; ++i) step({ signature: true });
  expect(c.orbitReport).toBe('RIM HIT IN 7.8S · BEND 0.0M/S');
  for (let i = 0; i < 120 * 6; ++i) step({ signature: true });
  expect(c.orbitReport).toMatch(/^PASS /);
  for (let i = 0; i < 120 * 6; ++i) step({ signature: true });
  expect(c.orbitReport).toMatch(/^RANGE \d+M NOW/);
  expect(sim.getPlayer()!.flight!.transit).toBe(0);
}, 15000);

it('retires the vacuum forecast on atmospheric contact and recalculates on recovery', () => {
  const { c, sim, step } = launch();
  const p = sim.getPlayer()!;
  step({ signature: true });
  expect(c.orbitPlot).toBe('SPACE 12S');
  p.pos.y = p.prevPos.y = 1199.9;
  p.vel.y = 8;
  step({ signature: true });
  expect(c.orbitPlot).toBeUndefined();
  expect(c.orbitReport).toBeUndefined();
  expect(c.orbitCue).toBe('CLIMB · 1200 M');
  step({ signature: true });
  expect(c.orbitPlot).toBe('SPACE 12S');
  expect(c.orbitReport).toContain('RANGE');
});

it('plots the post-climb ceiling return until the horizon instead of calling a false pass', () => {
  const { sim, c, step } = launch();
  const p = sim.getPlayer()!;
  for (let i = 0; i < 28 * 120; ++i) step({ signature: true, pitchUp: i < 24 * 120 });
  expect(p.pos.y).toBeCloseTo(4177.675, 2);
  expect(p.vel.y).toBeLessThan(-45);
  const { missM, interceptSec, horizonSec, orbitReport } = c;
  expect(orbitReport).toContain('RANGE 1060M IN 12.0S');
  expect(interceptSec).toBe(horizonSec);
  let closest = Infinity;
  for (let i = 0; i < 12 * 120; ++i) {
    step({ signature: true });
    closest = Math.min(closest, c.range);
  }
  expect(c.range).toBe(closest);
  expect(c.closing).toBeGreaterThan(0);
  expect(c.range).toBeCloseTo(1060.371, 2);
  expect(missM).toBeCloseTo(closest, 3);
}, 30000);

it.each([
  ['stardust', 3195, 33, 1640, 0, true],
  ['velvet_saucer', 1500, 0, 3470, 30, false],
  ['sol_drifter', 3310, -2, 3500, 40, true],
] as const)('tracks the ceiling on either or both craft while flying %s', (tier, y, vy, wingY, wingVy, jets) => {
  const { sim, c, step } = launch(tier);
  const [pilot, wing] = sim.aircraft;
  pilot.pos.y = y;
  pilot.vel.y = vy;
  wing.pos.y = wingY;
  wing.vel.y = wingVy;
  for (let i = 0; i < 12; ++i) step({ signature: jets });
  const { missM, interceptSec } = c;
  let closest = c.range;
  let at = 0;
  let peak = pilot.pos.y;
  for (let i = 1; i <= 12 * 120; ++i) {
    step({ signature: jets });
    peak = Math.max(peak, pilot.pos.y);
    if (c.range < closest) {
      closest = c.range;
      at = i;
    }
  }
  if (y === 3195) expect(peak).toBeGreaterThan(3200);
  else expect(at).toBeLessThan(12 * 120);
  expect(at).toBeGreaterThan(0);
  expect(missM).toBeCloseTo(closest, 3);
  expect(interceptSec * 120).toBeCloseTo(at, 6);
}, 15000);

it.each([6, 11])('names the brake after losing a Stardust match and measures a %i-tick counterpulse', ticks => {
  const { sim, c, step } = launch('stardust');
  for (let i = 0; i < 1019; ++i) step({ signature: true, throttleDown: i >= 910 && i < 948 });
  expect(c.matchedSeconds).toBeGreaterThan(0.5);
  for (let i = 0; i < 3; ++i) step({ signature: true, throttleUp: true });
  expect(c.matchedSeconds).toBe(0);
  expect(c.range).toBeGreaterThan(64);
  expect(c.orbitCue).toBe('SPACE + X · 3.3 M/S');
  const brake = jetCommand(c.orbitCue);
  for (let i = 0; i < ticks; ++i) step(brake);
  while (sim.tickCount < 1038) step({ signature: true });
  if (ticks === 6) {
    expect(c.orbitCue).toBe('SPACE + X · 3.2 M/S');
    expect(c.matchedSeconds).toBe(0);
  } else {
    expect(c.orbitCue).toBe('HOLD · 0.0 / 5 S');
    expect(c.matchedSeconds).toBeCloseTo(7 / 120);
  }
  while (sim.tickCount < 1630) step({ signature: true });
  expect(c.joined).toBe(false);
  step({ signature: true });
  expect(c.joined).toBe(ticks === 11);
}, 15000);

it.each([
  [74, 0, 3.2, 'SPACE + X'],
  [18, 0, -3.2, 'SPACE + SHIFT'],
  [70, 3.2, 0, 'SPACE + E'],
  [20, -3.2, 0, 'SPACE + Q'],
] as const)('corrects velocity rather than chasing the slot centre at %i m', (range, dx, dz, key) => {
  const { sim, c, step } = launch();
  const [pilot, wing] = sim.aircraft;
  wing.pos.z = pilot.pos.z - range;
  wing.vel.x = pilot.vel.x + dx;
  wing.vel.z = pilot.vel.z + dz;
  step({ signature: true });
  expect(c.orbitCue).toBe(key + ' · 3.2 M/S');
  const pulse = jetCommand(c.orbitCue);
  for (let i = 0; i < 18; ++i) step(pulse);
  expect(c.relativeSpeed).toBeLessThan(1.5);
  expect(c.matchedSeconds).toBeGreaterThan(0);
});
