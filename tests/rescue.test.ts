import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { launchRescue, observeJourney, reportJourney } from '../src/campaign/rescue';
import { FINISH, leg, readRescueLog, type Direction, type RescueLog } from '../src/campaign/rescueLog';
import { measureFormation, wingSpawn } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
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
      case 'drift': c.journey!.command({...createEmptyRawKeys(), throttleCut:true}); p.controls.throttle = 0; p.pos.y = wing.pos.y = 1400; break;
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
  return { c, p, f, wing, start, fly, cross, steer, maneuver, leave: () => { present = false; } };
}

function chain(direction: Direction, log = empty(), until = FINISH) {
  while (log[direction].length < until) {
    const { c, start, maneuver, cross } = approach(log, direction);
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
  expect(mist.c.journey?.stamps).toHaveLength(8);
});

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
  wing.pos.z = 500;
  wing.pos.y = 165;
  missed();
  wing.pos.y = 205;
  wing.vel.z = -69;
  missed();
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
  fly(1);
  expect(f.cue).toMatch(/dip/i);
  cross();
  expect(c.journey!.stamps).toHaveLength(12);
});
