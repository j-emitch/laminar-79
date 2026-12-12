import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { launchRescue, observeJourney, reportJourney } from '../src/campaign/rescue';
import { FINISH, leg, readRescueLog, type Direction, type RescueLog } from '../src/campaign/rescueLog';
import { measureFormation, wingSpawn } from '../src/sim/chorus';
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
  function maneuver() {
    switch (start.maneuver) {
      case 'soar': c.soaring = true; c.netWork = 8; break;
      case 'recorder': c.recorder = true; break;
      case 'match': c.joined = true; c.matchedSeconds = 5; p.pos.y = wing.pos.y = 1400; break;
      case 'drift': p.controls.throttle = 0; p.pos.y = wing.pos.y = 1400; break;
      case 'lift': case 'receive': c.sharedLift = true; break;
      case 'exchange': c.exchanged = c.leading = true; break;
      case 'home': case 'return':
        p.controls.wingRockSalutePulse = true;
        fly(1);
        p.controls.wingRockSalutePulse = false;
        c.answered = true;
    }
    fly(240);
  }
  return { c, p, f, wing, start, fly, cross, maneuver, leave: () => { present = false; } };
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
    pass.wing.harmony = 65;
    pass.fly(119);
    pass.wing.aero.glocActive = true;
    pass.fly(1);
    pass.wing.aero.glocActive = false;
    pass.fly(119);
    expect(pass.c.journey?.stamps).toHaveLength(10);
    pass.fly(1);
    expect(pass.c.journey?.stamps.at(-1)?.route).toBe('pass');
  });
});
