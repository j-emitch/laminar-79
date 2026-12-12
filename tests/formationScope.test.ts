import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import {
  bearingLive, checkingTail, chorusGuidance, crewWarning, escapePlot, crewSwitchAvailable, crewSwitch, pressCrewSwitch, formationBearing, formationReadings, formationReport, formationStatus, wakeColor, wingLamp,
} from '../src/cockpit/formationScope';
import { instruments } from '../src/cockpit/flightInstruments';
import { ChorusFlight, chorusInputs, chorusStep, measureFormation, wingSpawn } from '../src/sim/chorus';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';
import { bodyAxes, qFromAxisAngle, vAddScaled, vSub } from '../src/sim/math';

function pair() {
  const sim = new FluidSimEngine(1979);
  const world = 'grand_harmonic';
  const e = region(world);
  const spawn: CraftSpawnConfig = {
    id: 'p', name: 'P', isPlayer: true, tier: 'sol_drifter', upgrades: createDefaultDossier().upgrades,
    pos: e.playerSpawnPos, vel: e.playerSpawnVel, autoTrim: true,
  };
  sim.initWorld({ ...e, encounterId: e.id, expedition: true, spawns: [spawn, wingSpawn(spawn, world)] });
  const p = sim.getPlayer()!;
  const c = flightOf(p).chorus = new ChorusFlight('practice', world);
  const wing = sim.aircraft[1];
  return { p, wing, c, sim };
}

describe('CHORUS optical station', () => {
  it('guides a ready practice pair back onto a passage before a destination exists', () => {
    const { p, c } = pair();
    const f = flightOf(p);
    Object.assign(c, { joined: true, range: 35.4, relativeSpeed: 0.08, pairReady: true,
      orbitCue: 'RELEASE SPACE · 000°', pilotCue: 'CHORUS · ON YOUR WING' });
    expect(f.destination).toBeNull();
    expect(chorusGuidance(f)).toBe(c.orbitCue);
    c.orbitCue = 'TURN Q · 000°';
    expect(chorusGuidance(f)).toBe(c.orbitCue);
    c.pilotCue = 'CHORUS · BREAKING WIDE';
    expect(chorusGuidance(f)).toBe(c.pilotCue);
    c.pilotCue = 'CHORUS · ON YOUR WING';
    c.pairReady = false;
    expect(chorusGuidance(f)).toBe(c.pilotCue);
  });

  it('distinguishes the reply, passing side and steady second from a completed exchange', () => {
    const c = new ChorusFlight('practice', 'velvet_shear');
    const w = c.wingmate;
    w.requested = w.replying = true;
    c.ahead = -31.5;
    expect(formationStatus(c, false)).toBe('PASS · REPLYING');
    w.replying = false;
    w.passing = true;
    w.side = 1;
    expect(formationStatus(c, false)).toBe('PASS · RIGHT');
    w.side = -1;
    expect(formationStatus(c, false)).toBe('PASS · LEFT');
    c.ahead = 24;
    w.crossed = true;
    expect(formationStatus(c, false)).toBe('PASS · AHEAD');
    w.stable = 119;
    expect(formationStatus(c, false)).toBe('STEADY 0.9 / 1s');
    w.stable = 0;
    expect(formationStatus(c, false)).toBe('PASS · AHEAD');
    c.leading = c.exchanged = true;
    expect(formationStatus(c, false)).toBe('CHORUS · LEAD');
  });

  it('reads the flown separation independent of the enemy list', () => {
    const { p, wing, c, sim } = pair();
    expect(formationReport(c)).toContain('NO CONTACT');
    for (let i = 0; i < 120; i++) {
      const inputs = {};
      chorusInputs(sim, inputs);
      chorusStep(sim, sim.step(inputs));
    }
    expect(sim.getEnemies()).toHaveLength(0);
    const d = vSub(p.pos, wing.pos);
    const r = Math.hypot(d.x, d.y, d.z);
    expect(formationReport(c)).toContain(Math.round(r) + 'm');
    expect(formationReport(c)).not.toMatch(/Infinity|NaN|RIVAL/);
  });

  it('distinguishes a zero-closure flyby from a matched drift even when inverted', () => {
    const { p, wing, c } = pair();
    p.quat = qFromAxisAngle({ x: 0, y: 0, z: 1 }, Math.PI);
    const { right } = bodyAxes(p.quat);
    wing.pos = vAddScaled(p.pos, right, 20);
    wing.vel = { ...p.vel, y: p.vel.y + 90 };
    measureFormation(c, p, wing);
    expect(formationReadings(c)).toMatchObject({ arc: 'BEAM', side: 'R20m', speed: 'ΔV 90.0', closure: 'AT 0.0' });
    wing.vel = vAddScaled(p.vel, right, -2);
    measureFormation(c, p, wing);
    expect(formationReadings(c).closure).toBe('IN 2.0');
    expect(formationStatus(c, true)).toBe('MATCH 0.0 / 5s');
    wing.decohered = true;
    measureFormation(c, p, wing);
    expect(formationReport(c)).toContain('NO CONTACT');
  });

  it.each([-1, 1] as const)('illuminates only the aft craft side %i in signed work', side => {
    const { p, wing, c } = pair();
    wing.pos = { x: p.pos.x + side * 10, y: p.pos.y, z: p.pos.z + 33 };
    measureFormation(c, p, wing);
    const other = side === -1 ? 1 : -1;
    const dark = wingLamp(c, other);
    const idle = wingLamp(c, side);
    const light = (rgb: number) => [16, 8, 0].reduce((v, shift, i) => {
      const value = ((rgb >> shift) & 255) / 255;
      return v + [0.2126, 0.7152, 0.0722][i] * ((value + 0.055) / 1.055) ** 2.4;
    }, 0);
    expect((light(idle) + 0.05) / (light(dark) + 0.05)).toBeGreaterThan(7);
    expect(idle).not.toBe(0x34edff);
    c.wakePower = -4;
    expect(wingLamp(c, side)).toBe(0xff6300);
    expect(wingLamp(c, other)).toBe(dark);
    c.wakePower = 5;
    expect(wingLamp(c, side)).toBe(0x45ff80);
    expect(formationStatus(c, false)).toBe('WAKE +5 W/kg');
    c.ahead = 20;
    expect(wingLamp(c, side)).toBe(dark);
    expect(c.sharedLift).toBe(false);
  });

  it('never rounds a partial orbital hold to five seconds or a coincident pass to vertical', () => {
    const { c } = pair();
    for (let tick = 594; tick < 600; tick++) {
      c.matchedSeconds = tick / 120;
      expect(formationStatus(c, true)).toBe('MATCH 4.9 / 5s');
    }
    expect(formationBearing(0, 0, 0)).toContain('COINCIDENT');
    expect(formationBearing(0.3, 0.2, 0.1)).toContain('COINCIDENT');
    expect(formationBearing(0.1, 20, 0.1)).toContain('ABOVE');
    expect(formationBearing(0.1, -2, 0.1)).toContain('BELOW');
    expect(formationBearing(-0.001, -2, -8)).toContain('000°');
    expect(formationBearing(1, 0, 0)).toContain('090°');
  });

  it('relays entry attitude ahead of a reverse lead request and resumes following below the corridor', () => {
    const { p, wing } = pair();
    const f = flightOf(p);
    f.world = 'velvet_shear';
    const c = f.chorus = Object.assign(new ChorusFlight('reverse', f.world), {
      pilotCue: 'ROCK A-D-A', objective: 'FOLLOW MIST', joined: true,
      orbitCue: 'NOSE UP · 850M', orbitReport: '850M · DOWN 22M/S · 2.1S',
    });
    measureFormation(c, p, wing);
    expect(formationReport(c)).toBe(c.orbitReport);
    expect(chorusGuidance(f)).toBe(c.orbitCue);
    c.orbitReport = '';
    expect(chorusGuidance(f)).toBe(c.objective);
  });

  it('holds escape commands on the helmet, preserving only a live physical projection', () => {
    const { p, c, wing } = pair();
    const f = flightOf(p);
    const feed = Object.assign(c, { orbitReport: '' });
    for (const command of ['EVADE', 'VEER', 'BREAK', 'CONTACT', 'LYRA']) {
      c.orbitCue = command + ' · SPACE + Q';
      measureFormation(c, p, wing);
      expect(crewWarning(f)).toBe(c.orbitCue);
      expect(escapePlot(f, crewWarning(f))).toBe(false);
      feed.orbitReport = 'RIM HIT IN 0.6S';
      expect(escapePlot(f, crewWarning(f))).toBe(true);
      expect(escapePlot(f, '−G · STICK FREE')).toBe(false);
      feed.orbitReport = '';
    }
    c.orbitCue = 'HOLD · 3.0 / 5 S';
    expect(crewWarning(f)).toBe('');
    c.orbitCue = 'EVADE · SPACE + Q';
    c.range = Infinity;
    expect(crewWarning(f)).toBe('');
  });

  it('inhibits both halves of the rocker during pilot overload and recovery', () => {
    const { p, sim } = pair();
    const signals = sim.step({});
    const f = flightOf(p);
    for (const g of [-3, 9]) {
      f.pilotG = g;
      expect(crewSwitchAvailable(instruments(signals, p))).toBe(false);
    }
    f.pilotG = 1;
    p.aero.glocRecovering = true;
    expect(crewSwitchAvailable(instruments(signals, p))).toBe(false);
    p.aero.glocRecovering = false;
    expect(crewSwitchAvailable(instruments(signals, p))).toBe(true);
  });

  it('drives opposite thumb motions through pause and clears the live check on a new request', () => {
    const { p } = pair();
    const f = flightOf(p);
    pressCrewSwitch(f, 15, 'U');
    expect(crewSwitch(f, 15.1)).toBe(-1);
    expect(crewSwitch(f, 15.1)).toBe(-1);
    expect(crewSwitch(f, 15.5)).toBe(0);
    expect(checkingTail(f, 15.5)).toBe(true);
    expect(checkingTail({ ...f }, 15.5)).toBe(false);
    pressCrewSwitch(f, 15.6, 'R');
    expect(checkingTail(f, 15.6)).toBe(false);
    expect(crewSwitch(f, 15.72)).toBe(1);
    expect(crewSwitch(f, 16)).toBe(0);
  });

  it.each([1, 2, 4, 6, 12])('holds a bearing for 360 ticks before either reader paints, stride %i', stride => {
    const { sim, p } = pair();
    const f = flightOf(p);
    for (let i = 0; i < 83; i++) sim.step({});
    pressCrewSwitch(f, sim.simTime, 'R');
    for (let i = 0; i <= 372; i++) {
      if (i % stride === 0) {
        expect(bearingLive(f, sim.simTime)).toBe(i < 360);
        expect(bearingLive(f, sim.simTime)).toBe(i < 360);
      }
      sim.step({});
    }
    pressCrewSwitch(f, sim.simTime, 'R');
    expect(bearingLive(f, sim.simTime)).toBe(true);
    expect(bearingLive(f, 0)).toBe(false);
    pressCrewSwitch(f, sim.simTime, 'U');
    expect(bearingLive(f, sim.simTime)).toBe(false);
  });

  it('shows signed received wake when trailing on reverse Sahara after a transfer', () => {
    const c = new ChorusFlight('reverse', 'calibration');
    c.leading = true;
    c.wakePower = -3.7;
    expect(formationStatus(c, false, 'grand_harmonic')).toBe('TRAIL · WAKE -4 W/kg');
    c.wakePower = 3.2;
    expect(formationStatus(c, false, 'grand_harmonic')).toBe('TRAIL · WAKE +3 W/kg');
    expect(formationStatus(c, false, 'velvet_shear')).toBe('CHORUS · LEAD');
  });

  it('never invites a dip on a failed pair, while leaving the required reverse course intact', () => {
    const { p, wing } = pair();
    const f = flightOf(p);
    f.world = 'roche_slingshot';
    f.transit = 0.99;
    f.destination = 'grand_harmonic';
    const practice = f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      joined: true, pairReady: false, orbitCue: 'PAIR READY · NOSE DOWN',
    });
    measureFormation(practice, p, wing);
    expect(chorusGuidance(f)).toBe('EASE OFF · REGROUP');
    practice.orbitCue = 'CONTACT · SPACE + Q';
    expect(chorusGuidance(f)).toBe(practice.orbitCue);
    practice.orbitCue = 'PAIR READY · NOSE DOWN';
    practice.pairReady = true;
    expect(chorusGuidance(f)).toBe('PAIR READY · NOSE DOWN');
    const reverse = f.chorus = Object.assign(new ChorusFlight('reverse', f.world), {
      joined: true, pairReady: true, orbitCue: 'PAIR READY · NOSE DOWN', objective: 'Pelagia · turn 180°',
    });
    measureFormation(reverse, p, wing);
    expect(chorusGuidance(f)).toBe(reverse.objective);
    for (const cue of ['MOON · CLIMB', 'MOON · NOSE DOWN', 'CHORUS · RIDGE · CLIMB']) {
      reverse.pilotCue = cue;
      expect(chorusGuidance(f)).toBe(cue);
    }
  });

  it('keeps engine-off advice at the Sun Column and shows thermal approach guidance on the return', () => {
    const { c, p, wing } = pair();
    const f = flightOf(p);
    c.energyCue = '0 · CUT POWER';
    c.pilotCue = 'CHORUS · LOST CONTACT';
    expect(chorusGuidance(f)).toBe('0 · CUT POWER');
    const reverse = f.chorus = Object.assign(new ChorusFlight('reverse', f.world), {
      objective: 'Dust · 210 m', pilotCue: 'DUST · DESCEND TO 210M',
    });
    measureFormation(reverse, p, wing);
    expect(chorusGuidance(f)).toBe(reverse.pilotCue);
    reverse.sharedLift = true;
    expect(chorusGuidance(f)).toBe(reverse.objective);
    reverse.pilotCue = 'HOT · HOLD 65 M/S';
    expect(chorusGuidance(f)).toBe(reverse.pilotCue);
  });

  it('keeps zero work neutral and distinguishes each sign and lamp threshold', () => {
    const { c } = pair();
    for (const work of [-0.03, 0, 0.04]) {
      c.wakePower = work;
      expect(formationStatus(c, false)).toBe('WAKE 0 W/kg');
      expect(wakeColor(work)).toBe(wakeColor(0));
    }
    c.wakePower = -0.33;
    expect(formationStatus(c, false)).toBe('WAKE -0.3 W/kg');
    c.wakePower = 2.1;
    expect(formationStatus(c, false)).toBe('WAKE +2.1 W/kg');
    expect(new Set([-1.1, 0, 1.5, 2.1].map(wakeColor))).toHaveLength(4);
  });

  it('resolves cues by current world and leaves solo unchanged', () => {
    const { p, c } = pair();
    const f = flightOf(p);
    expect(chorusGuidance()).toBe('');
    c.orbitCue = 'MATCH';
    c.pilotCue = 'BANK LEFT';
    expect(chorusGuidance(f)).toBe('BANK LEFT');
    f.destination = 'velvet_shear';
    expect(chorusGuidance(f)).toBe('');
    f.world = 'roche_slingshot';
    expect(chorusGuidance(f)).toBe('MATCH');
    c.joined = true;
    expect(chorusGuidance(f)).toBe('');
  });
});

it('lets a real breakaway interrupt dust navigation and restores the vector after the reply', () => {
  const { p, wing } = pair();
  const f = flightOf(p);
  const c = f.chorus = new ChorusFlight('rescue', 'grand_harmonic');
  c.objective = 'Dust · aim for 210 m · 012° 800 m';
  c.sharedLift = c.joined = true;
  measureFormation(c, p, wing);
  for (const cue of ['CHORUS · BREAKING WIDE', 'CHORUS · WATCH ME ROCK', 'CHORUS · I FEEL IT', 'TRUST · 16.5M OFFSET',
    'RETRY · LEVEL WINGS', 'SLOW · IAS 117 KT', 'ROCK · HOLD MIDDLE 2×']) {
    c.pilotCue = cue;
    expect(chorusGuidance(f)).toBe(cue);
  }
  c.pilotCue = 'CHORUS · COOLING';
  c.wakePower = 1.8;
  expect(formationStatus(c, false)).toContain('COOLING · WAKE +1.8');
  expect(chorusGuidance(f)).toBe(c.objective);
  c.pilotCue = 'CHORUS · ON YOUR WING';
  expect(formationStatus(c, false)).toBe('WAKE +1.8 W/kg');
  expect(chorusGuidance(f)).toBe(c.objective);
});
