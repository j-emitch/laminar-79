import { describe, expect, it } from 'vitest';
import { chorusBoard } from '../src/campaign/chorusBoard';
import { expeditionVector } from '../src/campaign/routeBoard';
import { chorusGuidance } from '../src/cockpit/formationScope';
import { rendezvous } from '../src/sim/rendezvous';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { positionCrew, prepareCrew } from '../src/campaign/crewLaunch';
import { launchRescue, observeJourney, reportJourney } from '../src/campaign/rescue';
import { FINISH, leg, readRescueLog, type Direction, type RescueLog } from '../src/campaign/rescueLog';
import { chorusInputs, chorusStep, measureFormation, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { qFromAxisAngle } from '../src/sim/math';
import { flightOf, QUALIFICATIONS } from '../src/sim/flightMastery';

const full = { discoveries: [], qualifications: [...QUALIFICATIONS] };
const empty = (): RescueLog => ({ rescue: [], reverse: [] });

// Exercise the observer boundary with isolated sibling events. Flight proofs
// for each producer run in their own tests and the integrated journey.
function approach(log: RescueLog, direction: Direction) {
  const c = launchRescue(full, log, direction)!;
  const start = leg(direction, log[direction].length);
  const sim = new FluidSimEngine(1979);
  const world = region(c.start);
  const spawn: CraftSpawnConfig = {
    id: 'player', name: 'Operator', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
    upgrades: createDefaultDossier().upgrades, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
  };
  sim.initWorld({ ...world, encounterId: c.start, expedition: true, spawns: [spawn, wingSpawn(spawn, c.start)] });
  const signals = sim.step({});
  const [p, wing] = sim.aircraft;
  const f = flightOf(p);
  f.chart = full;
  f.chorus = c;
  let tick = 0;
  let present = start.paired;
  for (const a of [p, wing]) {
    a.pos = {x: 0, y: 205, z: a.isPlayer ? 540 : 500};
    a.vel = {x: 0, y: 0, z: -80};
    a.omega = {x: 0, y: 0, z: 0};
    a.aero.terrainProximityWarn = a.aero.isStalled = false;
    flightOf(a).pilotG = 1;
  }
  function fly(count: number) {
    for (let i = 0; i < count; i++) {
      const companion = present ? wing : undefined;
      measureFormation(c, p, companion);
      observeJourney(c, p, companion, signals, ++tick);
    }
  }
  fly(2);
  function cross(valid = true) {
    p.pos.y = wing.pos.y = 1350;
    f.destination = start.destination;
    f.transit = 1;
    fly(1);
    if (f.transit !== 1) return;
    f.transit = 0;
    f.destination = null;
    f.world = start.destination;
    if (start.paired && valid) c.pairedTransfers++;
    if (f.world === 'roche_slingshot') present = true;
    fly(1);
  }
  function steer() {
    for (let i = 0; i < 12; i++) c.journey!.command({ ...createEmptyRawKeys(), pitchDown: true });
  }
  function maneuver() {
    steer();
    switch (start.maneuver) {
      case 'soar': c.soaring = true; c.netWork = 8; break;
      case 'recorder': c.recorder = true; break;
      case 'match': c.joined = true; c.matchedSeconds = 5; p.pos.y = wing.pos.y = 1400; break;
      case 'lagoon':
        for (const a of [p, wing]) {
          a.pos.z = a.isPlayer ? -340 : -380;
          const sample = sim.terrain.sample(a.pos, a.wingspan);
          a.aero.overWater = sample.overWater;
          a.aero.waterDepth = sample.waterDepth;
        }
        break;
      case 'drift':
        c.journey!.command({ ...createEmptyRawKeys(), throttleCut: true });
        p.controls.throttle = 0;
        p.aero.energyBudget!.poweredImpulse = 0;
        p.pos.y = wing.pos.y = 1400;
        break;
      case 'lift': case 'receive':
        c.sharedLift = true;
        p.flowSample.thermalUpdraft = wing.flowSample.thermalUpdraft = 6;
        p.vel.y = wing.vel.y = 2;
        break;
      case 'exchange': case 'follow':
        c.exchanged = c.leading = true;
        p.aero.waterfallProximity = wing.aero.waterfallProximity = 0.5;
        break;
      case 'depart': case 'home': case 'return':
        p.controls.wingRockSalutePulse = true;
        fly(1);
        p.controls.wingRockSalutePulse = false;
        c.answered = true;
    }
    fly(240);
  }
  return { c, p, f, wing, sim, start, fly, cross, steer, maneuver, leave: () => { present = false; } };
}

function chain(direction: Direction, log = empty(), until = FINISH) {
  while (log[direction].length < until) {
    const { c, start, maneuver, cross } = approach(log, direction);
    expect(c.exchanged).toBe(start.crossing && start.maneuver === 'exchange');
    expect(c.sharedLift).toBe(start.crossing && ['lift', 'receive'].includes(start.maneuver));
    if (start.crossing) cross();
    else maneuver();
    expect(reportJourney(c, log), start.mark).toBe(true);
    expect(reportJourney(c, log)).toBe(false);
    const saved = readRescueLog(JSON.parse(JSON.stringify(log)), true);
    expect(saved[direction]).toHaveLength(log[direction].length);
    log = saved;
  }
  return log;
}

describe('Bring Chorus Home', () => {
  it('holds Orion altitude for a continuous reverse arrival and restores the descent after coasting', () => {
    const log = chain('reverse', chain('rescue'), 7);
    const { c, p, f, wing, sim, cross, fly } = approach(log, 'reverse');
    expect(c.journey!.awaitingDrift).toBe(true);
    cross();
    sim.passage.inbound = true;
    expect(f.world).toBe('roche_slingshot');
    expect(expeditionVector(sim)).toContain('Coast behind Velvet');
    rendezvous(sim, c, p, wing);
    fly(1);
    expect(chorusGuidance(f)).toContain('Coast behind Velvet');
    c.journey!.command({ ...createEmptyRawKeys(), throttleCut: true });
    p.controls.throttle = 0;
    p.aero.energyBudget!.poweredImpulse = 0;
    fly(119);
    expect(chorusGuidance(f)).toContain('Coast with Velvet');
    fly(1);
    expect(c.journey!.awaitingDrift).toBe(false);
    rendezvous(sim, c, p, wing);
    expect(expeditionVector(sim)).toContain('850');
    expect(chorusGuidance(f)).toBe(c.orbitCue);
  });

  it('requires a full second with zero delivered impulse while both pilots fall together above Orion', () => {
    const log = chain('reverse', chain('rescue'), 8);
    const { c, p, wing, fly, start } = approach(log, 'reverse');
    expect(start.maneuver).toBe('drift');
    p.pos.y = wing.pos.y = 1400;
    p.vel.y = wing.vel.y = -28;
    c.journey!.command({ ...createEmptyRawKeys(), throttleCut: true });
    p.controls.throttle = 0;
    c.orbitJets = true;
    p.aero.energyBudget!.poweredImpulse = 0.14;
    fly(150);
    expect(reportJourney(c, log)).toBe(false);
    expect(c.objective).toContain('Release jets');
    c.orbitJets = false;
    p.aero.energyBudget!.poweredImpulse = 0;
    fly(119);
    p.aero.energyBudget!.poweredImpulse = 0.0001;
    fly(1);
    p.aero.energyBudget!.poweredImpulse = 0;
    fly(119);
    expect(reportJourney(c, log)).toBe(false);
    fly(1);
    expect(reportJourney(c, log)).toBe(true);
  });

  it('separates practice, rescue and return and restores both journeys at each checkpoint', () => {
    expect(launchRescue(createDefaultDossier().chart, empty(), 'rescue')).toBeUndefined();
    expect(launchRescue(full, empty(), 'reverse')).toBeUndefined();
    const log = chain('reverse', chain('rescue'));
    expect(log.rescue.map(r => r.mark)).toEqual([
      'soar', 'to-twin_mirrors', 'recorder', 'to-roche_slingshot', 'match', 'to-grand_harmonic',
      'lift', 'to-velvet_shear', 'exchange', 'to-free_flight', 'divide', 'to-calibration', 'home',
    ]);
    expect(log.reverse.at(-1)?.mark).toBe('return');
    expect(log.rescue[10].route).toBe('coast');
    expect(launchRescue(full, log, 'rescue')?.journey?.stamps).toHaveLength(0);
  });

  it('rejects premature turns, a short match, a false handoff and solo homecoming', () => {
    const log = chain('rescue', empty(), 4);
    const orbit = approach(log, 'rescue');
    orbit.p.pos.y = orbit.wing.pos.y = 1400;
    orbit.c.joined = true;
    orbit.c.matchedSeconds = 4.99;
    orbit.fly(180);
    orbit.cross();
    expect(orbit.f.transit).toBe(0.99);
    expect(reportJourney(orbit.c, log)).toBe(false);
    const missed = approach(chain('rescue', log, 5), 'rescue');
    missed.cross(false);
    expect(missed.c.objective).toContain('Missed crossing');
    const home = approach(chain('rescue', log, 12), 'rescue');
    home.leave();
    home.maneuver();
    expect(home.c.journey?.stamps).toHaveLength(12);
  });

  it('tests both pilots for the high route and restarts the hold after a blackout', () => {
    const pass = approach(chain('rescue', empty(), 10), 'rescue');
    pass.p.pos.y = pass.wing.pos.y = 540;
    pass.p.pos.z = -360;
    pass.wing.pos.z = -400;
    pass.wing.harmony = 35;
    pass.fly(190);
    expect(pass.c.objective).toContain('coast');
    expect(pass.c.objective).toBe('Velvet · Hull damaged · coast 120–220 m');
    pass.wing.harmony = 65;
    pass.fly(119);
    pass.wing.aero.glocActive = true;
    pass.fly(1);
    pass.wing.aero.glocActive = false;
    pass.steer();
    pass.fly(119);
    expect(pass.c.journey?.stamps).toHaveLength(10);
    pass.fly(1);
    expect(pass.c.journey?.stamps.at(-1)?.route).toBe('pass');
  });
});

it('requires joint use of thermal lift after the wake and spray after the exchange', () => {
  const log = chain('rescue', empty(), 6);
  const dust = approach(log, 'rescue');
  dust.c.sharedLift = true;
  dust.p.flowSample.thermalUpdraft = 10;
  dust.p.vel.y = 5;
  dust.fly(250);
  expect(dust.c.objective).toContain('210 m');
  expect(dust.c.journey?.stamps).toHaveLength(6);
  const mist = approach(chain('rescue', log, 8), 'rescue');
  mist.steer();
  mist.c.leading = mist.c.exchanged = true;
  mist.wing.aero.waterfallProximity = 0.6;
  mist.fly(260);
  expect(mist.c.objective).toContain('Mist · alt 180 m');
  mist.wing.pos.z = 440;
  mist.fly(1);
  expect(mist.c.objective).toContain('close to 50 m');
  mist.wing.pos.z = 500;
  mist.wing.vel.z = -62;
  mist.fly(1);
  expect(mist.c.objective).toContain('ΔV under 18 m/s');
  expect(mist.c.journey?.stamps).toHaveLength(8);
});

it.each([[6, 'Dust'], [8, 'Mist']] as const)(
  'retains earned direction through overload and a premature transfer on leg %i', (index, cue) => {
    const leg = approach(chain('rescue', empty(), index), 'rescue');
    if (index === 6) leg.c.sharedLift = true;
    else leg.c.leading = leg.c.exchanged = true;
    leg.p.aero.glocActive = true;
    leg.fly(1);
    expect(leg.c.objective).toContain(cue);
    leg.p.aero.glocActive = false;
    flightOf(leg.p).transit = 1;
    leg.fly(1);
    expect(leg.c.objective).toContain(cue);
    expect(leg.c.journey?.stamps).toHaveLength(index);
  },
);

it('denies hands-off legs, stale replies and unsustained joint recovery', () => {
  const complete = chain('rescue');
  const depart = approach(complete, 'reverse');
  depart.c.answered = true;
  depart.fly(350);
  expect(depart.c.journey?.stamps).toHaveLength(0);
  const delta = approach(chain('reverse', complete, 4), 'reverse');
  delta.p.aero.waterfallProximity = delta.wing.aero.waterfallProximity = 0.8;
  delta.fly(300);
  expect(delta.c.journey?.stamps).toHaveLength(4);
  const end = approach(chain('rescue', empty(), 12), 'rescue');
  end.p.controls.wingRockSalutePulse = true;
  end.fly(1);
  end.p.controls.wingRockSalutePulse = false;
  end.c.answered = true;
  end.fly(119);
  end.wing.aero.glocActive = true;
  end.fly(1);
  end.wing.aero.glocActive = false;
  end.fly(200);
  expect(end.c.journey?.stamps).toHaveLength(12);
  end.maneuver();
  expect(end.c.objective).toContain('HOME');
  end.fly(960);
  expect(end.c.objective).toBe('');
});

it('requires both craft to hold the Gaia corridor and rejects a loose or off-axis pair', () => {
  const log = chain('rescue', empty(), 10);
  const { wing, p, steer, fly, c } = approach(log, 'rescue');
  steer();
  const missed = () => {
    fly(260);
    expect(c.journey!.stamps).toHaveLength(10);
  };
  // A 140 m pair may transfer from orbit but cannot claim the coast.
  wing.pos.z = 400;
  missed();
  expect(c.objective).toContain('Close to 15');
  wing.pos.z = 460;
  missed();
  expect(c.objective).toContain('Close to 15–79 m');
  wing.pos.z = 530;
  missed();
  expect(c.objective).toContain('Open to 15');
  wing.pos.z = 500;
  wing.pos.y = 165;
  missed();
  expect(c.objective).toContain('Match height');
  wing.pos.y = 205;
  wing.vel.z = -69;
  missed();
  expect(c.objective).toContain('Match speed');
  wing.vel.z = -80;
  wing.pos.x = p.pos.x = 500;
  missed();
  wing.pos.x = p.pos.x = 0;
  wing.pos.y = p.pos.y = 260;
  missed();
  wing.pos.y = p.pos.y = 205;
  wing.vel.x = p.vel.x = 90;
  missed();
  wing.vel.x = p.vel.x = 0;
  fly(239);
  expect(c.journey!.stamps).toHaveLength(10);
  fly(1);
  expect(c.journey!.stamps.at(-1)?.route).toBe('coast');
  expect(c.journey!.message).toContain('coast');
  expect(c.journey!.lastWasCrossing).toBe(false);
});

it('gives a named transfer course and a descent cue after a paired crossing', () => {
  const log = chain('rescue', empty(), 9);
  const { f, p, wing, c, cross, fly } = approach(log, 'rescue');
  p.pos.y = wing.pos.y = 1350;
  f.destination = 'free_flight';
  f.transit = 0.76;
  fly(1);
  expect(c.objective).toContain('Gaia · 000° · 76%');
  cross();
  expect(c.journey!.lastWasCrossing).toBe(true);
  fly(1);
  expect(c.objective).toContain('850');
  expect(f.cue).toBe(c.objective);
});

it('archives the earned maneuver and its opening, even when a crossing saves only one frame', () => {
  const before = chain('rescue', empty(), 6);
  const lift = approach(before, 'rescue');
  lift.fly(180);
  lift.maneuver();
  reportJourney(lift.c, before);
  const earned = before.tape;
  expect(earned?.world).toBe('grand_harmonic');
  expect(before.archive?.[0].opening?.samples.length).toBe(6);
  const crossing = approach(before, 'rescue');
  crossing.fly(26);
  crossing.cross();
  expect(crossing.c.tape.snapshot()?.samples.length).toBe(1);
  expect(reportJourney(crossing.c, before)).toBe(true);
  const saved = readRescueLog(JSON.parse(JSON.stringify(before)), true);
  expect(saved.tape).toEqual(earned);
  expect(saved.archive?.[0]).toMatchObject({ direction: 'rescue', index: 6, finish: earned });
  const finished = chain('reverse', chain('rescue', saved));
  expect(finished.archive).toHaveLength(14);
  expect(finished.archive?.find(r => r.direction === 'rescue' && r.index === 6)?.finish).toEqual(earned);
  const clip = saved.archive![0];
  const bad = [
    { ...clip, index: 3 }, { ...clip, index: 12 }, { ...clip, direction: 'reverse' },
    { ...clip, finish: { ...clip.finish, world: 'calibration' } },
    { ...clip, finish: { ...clip.finish, samples: [['<svg>']] } },
    { ...clip, finish: { ...clip.finish, samples: Array(97).fill(clip.finish.samples[0]) } },
  ];
  expect(readRescueLog({ ...saved, archive: bad }, true).archive).toBeUndefined();
  expect(readRescueLog({ ...saved, archive: [clip, clip] }, true).archive).toHaveLength(1);
  expect(readRescueLog(saved, false).archive).toBeUndefined();
});

it('synchronizes dip guidance and crossing permission with the current orbital clearance', () => {
  const { f, p, wing, c, fly, cross } = approach(chain('rescue', empty(), 11), 'rescue');
  expect(c.objective).not.toMatch(/dip/i);
  p.pos.y = wing.pos.y = 1350;
  f.destination = 'calibration';
  f.transit = 0.99;
  const hold = () => {
    fly(1);
    expect(c.objective).toContain('regroup');
    expect(f.cue).not.toMatch(/dip/i);
  };
  wing.pos.z = p.pos.z - 141;
  hold();
  wing.pos.z = p.pos.z - 11;
  hold();
  wing.pos.z = p.pos.z - 40;
  wing.vel.z = p.vel.z + 24;
  hold();
  wing.vel.z = p.vel.z;
  p.pos.y = wing.pos.y = 1199;
  hold();
  p.pos.y = wing.pos.y = 1350;
  Object.assign(c, { pairReady: false });
  hold();
  cross();
  expect(f.transit).toBe(0.99);
  expect(c.journey!.stamps).toHaveLength(11);
  Object.assign(c, { pairReady: true });
  c.joined = false;
  hold();
  c.joined = true;
  wing.aero.glocActive = true;
  hold();
  wing.aero.glocActive = false;
  f.transit = 0.98;
  fly(1);
  expect(f.cue).not.toMatch(/dip/i);
  f.transit = 0.99;
  c.orbitJets = true;
  fly(1);
  expect(f.cue).toContain('Release Space');
  c.orbitJets = false;
  fly(1);
  expect(f.cue).not.toContain('Release Space');
  expect(f.cue).toMatch(/dip/i);
  cross();
  expect(c.journey!.stamps).toHaveLength(12);
});

it('keeps the coached recorder input while close to water without awarding an unsafe recovery', () => {
  const log = chain('rescue', empty(), 2);
  const { p, c, fly } = approach(log, 'rescue');
  c.oceanCue = 'SHIFT · DIVE TO SPLASH';
  p.aero.terrainProximityWarn = true;
  fly(1);
  expect(c.objective).toBe(c.oceanCue);
  c.recorder = true;
  fly(1);
  expect(reportJourney(c, log)).toBe(false);
  p.aero.terrainProximityWarn = false;
  fly(1);
  expect(reportJourney(c, log)).toBe(true);
});

it('keeps the return heading when the pilot dips in the wrong direction above the arc', () => {
  const log = chain('reverse', chain('rescue'), 9);
  const { f, p, wing, c, fly } = approach(log, 'reverse');
  p.pos.y = wing.pos.y = 1549;
  f.destination = 'grand_harmonic';
  f.transit = 0.99;
  fly(1);
  const turn = c.objective;
  expect(turn).toContain('turn 180°');
  f.transit = 1;
  fly(1);
  expect(f.transit).toBe(0.99);
  expect(c.objective).toBe(turn);
  expect(reportJourney(c, log)).toBe(false);
});

it('keeps both homecomings while resuming either repeat trip and both Gaia approaches', () => {
  const log = chain('reverse', chain('rescue'));
  const reload = (value: RescueLog) => readRescueLog(JSON.parse(JSON.stringify(value)), true);
  const run = (direction: Direction, index: number) => {
    const probe = approach({ ...log, [direction]: log[direction].slice(0, index) }, direction);
    if (index % 2) probe.cross();
    else probe.maneuver();
    expect(reportJourney(probe.c, log)).toBe(true);
    expect(log.rescue).toHaveLength(FINISH);
    expect(log.reverse).toHaveLength(FINISH);
    const saved = reload(log);
    expect(launchRescue(full, saved, direction)?.journey?.stamps).toHaveLength((index + 1) % FINISH);
    return saved;
  };
  run('rescue', 0);
  run('reverse', 0);
  const gaia = run('reverse', 1);
  expect(chorusBoard(full, gaia)).toContain('Launch checkpoint reverse · Gaia · Ice');
  expect(chorusBoard(full, gaia)).toContain('Gaia · Coast');
  expect(launchRescue(full, gaia, 'reverse', true)?.journey?.stamps).toHaveLength(0);
  expect(launchRescue(full, gaia, 'rescue')?.journey?.stamps).toHaveLength(1);
  expect(readRescueLog(gaia, false).rerun).toBeUndefined();
  expect(reload({ ...gaia, rescue: [] }).rerun).toBeUndefined();
  expect(reload({ ...gaia, rerun: { rescue: gaia.reverse, reverse: gaia.reverse } }).rerun).toBeUndefined();
  for (let i = 2; i < FINISH; i++) run('reverse', i);
  expect(log.rerun?.reverse).toBeUndefined();
  expect(log.rerun?.rescue).toHaveLength(1);
  for (let i = 1; i < FINISH; i++) run('rescue', i);
  expect(log.rerun).toBeUndefined();
});

it('holds both pilots in the shallow Pelagia channel for a continuous second', () => {
  const log = chain('reverse', chain('rescue'), 10);
  const { p, wing, c, sim, fly, steer } = approach(log, 'reverse');
  function position(z: number, x = 35) {
    for (const a of [p, wing]) {
      a.pos.x = x;
      a.pos.z = z - (a.isPlayer ? 0 : 40);
      const sample = sim.terrain.sample(a.pos, a.wingspan);
      a.aero.overWater = sample.overWater;
      a.aero.waterDepth = sample.waterDepth;
    }
  }
  function pending() {
    expect(reportJourney(c, log)).toBe(false);
    expect(c.journey!.stamps).toHaveLength(10);
    expect(c.journey!.approachingLagoon).toBe(true);
  }

  steer();
  // The earlier exploit held an otherwise valid line over deep ocean.
  position(-2292, 131);
  expect(p.aero.waterDepth).toBeGreaterThan(100);
  fly(240);
  pending();
  expect(c.objective).toContain('Lagoon');
  expect(c.objective).toContain('°');
  // Even shallow water and the correct altitude do not locate the channel.
  position(-195, 185);
  expect(p.aero.overWater).toBe(true);
  expect(p.aero.waterDepth).toBeLessThan(16);
  fly(150);
  pending();

  position(-340);
  wing.aero.overWater = false;
  fly(150);
  pending();
  wing.aero.overWater = true;
  wing.aero.waterDepth = 35;
  fly(150);
  pending();
  position(-340);
  wing.pos.y = 225;
  fly(150);
  pending();
  wing.pos.y = 205;
  p.vel.x = wing.vel.x = 90;
  fly(150);
  pending();
  expect(c.objective).toContain('000° or 180°');
  p.vel.x = wing.vel.x = 0;
  fly(119);
  pending();
  // Velvet alone crosses the northern edge of the inner lagoon.
  position(-535);
  fly(1);
  pending();
  position(-340);
  fly(119);
  pending();
  fly(1);
  expect(reportJourney(c, log)).toBe(true);
  expect(c.journey!.approachingLagoon).toBe(false);
  const saved = readRescueLog(JSON.parse(JSON.stringify(log)), true);
  expect(saved.reverse.at(-1)?.mark).toBe('lagoon');
  expect(launchRescue(full, saved, 'reverse')?.objective).toContain('180°');
});

it.each([24, 30, 40])('flies the stock lagoon line reading the cue once every %i ticks', interval => {
  const log = chain('reverse', chain('rescue'), 10);
  const c = launchRescue(full, log, 'reverse')!;
  const sim = new FluidSimEngine(1979);
  const enc = region(c.start);
  const spawns: CraftSpawnConfig[] = [{
    id: 'player', name: 'Operator', tier: 'sol_drifter', isPlayer: true,
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, autoTrim: true,
    upgrades: createDefaultDossier().upgrades,
  }];
  positionCrew(enc, c, spawns);
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns });
  const f = flightOf(sim.getPlayer()!);
  f.chart = full;
  f.chorus = c;
  prepareCrew(sim, c);
  let push = false;
  let ticks = 0;
  for (let i = 0; i < 1650; i++) {
    if (i % interval === 0) push = chorusGuidance(f).includes('dip 0.6 s');
    if (push) ticks++;
    const inputs = { player: { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, pitchDown: push } };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (reportJourney(c, log)) break;
  }
  expect(ticks).toBeGreaterThanOrEqual(60);
  expect(ticks).toBeLessThanOrEqual(80);
  expect(log.reverse.at(-1)?.mark).toBe('lagoon');
}, 30_000);

it('stops the earned tape on the qualifying physics step even when the frame runs longer', () => {
  const log = chain('rescue', empty(), 4);
  const { c, p, wing, fly } = approach(log, 'rescue');
  p.pos.y = wing.pos.y = 1550;
  fly(50);
  c.matchedSeconds = 5;
  c.joined = true;
  fly(1);
  const earned = c.tape.snapshot(true)!;
  expect(earned.tailTicks).toBe(23);
  wing.vel.x = 7;
  fly(11); // a late-rendered frame can include a new jet command
  expect(c.tape.snapshot(true)?.samples.at(-1)?.[10]).toBe(700);
  expect(reportJourney(c, log)).toBe(true);
  expect(log.tape).toEqual(earned);
  expect(log.archive?.[0].finish).toEqual(earned);
  expect(log.tape?.samples.at(-1)?.[10]).toBe(0);
});

it('calls the southbound turn, expected stopping angle and paired clearance on both channels', () => {
  const { c, f, fly, p, wing, sim } = approach(chain('reverse', chain('rescue'), 1), 'reverse');
  function cue(bearing: number, yaw = 0) {
    p.quat = qFromAxisAngle({ x: 0, y: 1, z: 0 }, -bearing * Math.PI / 180);
    p.omega.y = yaw;
    fly(1);
    expect(expeditionVector(sim)).toBe(c.objective);
    return chorusGuidance(f);
  }
  expect(cue(0)).toContain('1,250');
  p.pos.y = wing.pos.y = 1250;
  f.destination = 'twin_mirrors'; // wrong way, even when the solo arc is full
  f.transit = 0.99;
  expect(cue(10)).toContain('E · turn 180° · 18%');
  expect(cue(350)).toContain('Q · turn 180° · 18%');
  c.orbitJets = true;
  expect(cue(45)).toContain('Release Space');
  c.orbitJets = false;
  f.destination = null;
  f.transit = 0;
  expect(cue(145, -0.7)).toContain('50%');
  expect(cue(168, -0.7)).toContain('Centre');
  expect(cue(168)).toContain('E · turn');
  f.destination = 'free_flight';
  f.transit = 0.99;
  c.pairReady = false;
  expect(cue(180)).toContain('regroup');
  c.pairReady = true;
  expect(cue(180)).toContain('Dip');
});
