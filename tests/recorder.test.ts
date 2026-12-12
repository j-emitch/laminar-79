import { instruments, mediumReport, timedAction } from '../src/cockpit/flightInstruments';
import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep, interruptChorus } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { bodyAxes, vDot } from '../src/sim/math';
import { recorderApproach } from '../src/sim/recorder';
import type { CraftTierId } from '../src/sim/types';

function fly(tier: CraftTierId, miss = '', wait = 18, ring?: boolean) {
  const early = miss === 'early';
  const abort = miss === 'abort';
  const sim = new FluidSimEngine(abort ? 8034 : early ? 5678 : 1979);
  const enc = region('twin_mirrors');
  const spawn: CraftSpawnConfig = {
    id: 'p', name: 'Pilot', isPlayer: true, tier, pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, enc.terrainConfig.waterLevel!);
  if (miss === 'side') spawn.pos.x += 14;
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [spawn] });
  const p = sim.getPlayer()!, f = p.flight!;
  const c = new ChorusFlight('practice', 'twin_mirrors');
  f.chorus = c;
  const cues = new Set<string>();
  let pressureTicks = 0, contact = 0, dropped = false;
  let pull = Infinity, lift = false, nearest = Infinity;
  let liftSpeed = 0, charge = 0, descending = 0, supported = 0, breach = 0;
  for (let i = 0; i < 1350; i++) {
    const dive = i >= wait && i < (early ? 28 : tier === 'stardust' ? 48 : 65);
    if (abort ? p.pos.z < 133 : p.pos.z <= (early ? 218 : 135)) pull = Math.min(i, pull);
    const rise = i >= pull && i < pull + (abort ? 9 : early ? 109 : 85);
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode:'persistent',
      throttleUp: i >= wait && i < (abort ? 106 : early ? 102 : 101),
      pitchDown: (dive && miss !== 'idle') || (abort && i >= 586 && i < 626),
      boost: ring !== undefined && i >= pull && i < pull + 115,
      signature: ring === true && i >= pull && i < pull + 115,
      pitchUp: (rise && miss !== 'sink') || (abort && p.pos.z < 50 && p.pos.z > 14),
    }});
    if (i === pull + 93) {
      liftSpeed = p.vel.y;
      charge = p.aero.boostCharge!;
    }
    if (miss === 'interrupted' && i === 485) continue;
    chorusStep(sim, s);
    if (c.oceanCue === 'COUPLING · HOLD') contact++;
    if (!dropped && ((miss === 'backlog' && contact === 13) || (miss === 'tow' && c.coupled))) {
      interruptChorus(p);
      expect(c.coupled).toBe(false);
      dropped = true;
    }
    if (abort && f.medium === 'submerged') {
      if (Math.hypot(p.pos.x, p.pos.z - 100) < 47 && p.flowSample.velocity.y > 1 &&
          p.controls.pitch > .12 && p.vel.y > 0) supported++;
      if (supported && p.vel.y < 0) descending++;
    }
    if (!breach && f.medium === 'breaching') breach = Math.hypot(p.pos.x, p.pos.z - 100);
    if (f.medium !== 'air') nearest = Math.min(nearest, Math.hypot(p.pos.x, p.pos.z - 100));
    if (f.medium !== 'air' && c.recorder) throw Error('premature recovery');
    if (c.oceanCue.includes(' KPA')) pressureTicks++;
    if (!miss && f.medium === 'submerged' && (c.coupled || c.oceanCue.startsWith('COUPLING'))) {
      const expected = Math.round(f.depthM * 9.80665 * p.aero.localG! * 1.025);
      expect(mediumReport(instruments(s, p))).toContain(expected + ' kPa');
    }
    cues.add(c.oceanCue);
    if (c.oceanCue.startsWith('LOCKED')) lift = true;
    if (c.recorder || i > 800 && !lift) break;
  }
  return { p, c, f, lift, cues, pressureTicks, dropped, sim, nearest, liftSpeed, charge, supported, descending, breach };
}

it.each(['sol_drifter','velvet_saucer','stardust'] as const)('recovers the recorder and clears the vent in a %s', tier => {
  const { c, f, lift, cues, pressureTicks } = fly(tier);
  expect(pressureTicks).toBeGreaterThanOrEqual(150);
  expect(lift).toBe(true);
  expect(cues.has('PULL UP AT VENT')).toBe(true);
  expect([...cues].some(cue => cue.startsWith('AIM 14M · '))).toBe(true);
  expect([...cues].some(cue => /RIDE JET · [1-9][0-9]* KPA/.test(cue))).toBe(true);
  const assist = tier === 'stardust' ? 'VORTEX' : tier === 'sol_drifter' ? 'FLAPS' : 'VECTOR UP';
  expect([...cues].some(cue => cue.endsWith(assist))).toBe(true);
  expect(c.recorder).toBe(true);
  expect(f.chart.qualifications).toEqual([]);
});

it.each(['idle', 'side', 'sink', 'interrupted'])('denies a %s approach', miss => {
  const { c, lift } = fly('sol_drifter', miss);
  expect(lift).toBe(['sink','interrupted'].includes(miss));
  expect(c.recorder).toBe(false);
});


it.each(['backlog', 'tow'])('breaks an unfinished recovery after discarded time with consecutive ticks (%s)', miss => {
  const attempt = fly('sol_drifter', miss);
  expect(attempt.dropped).toBe(true);
  expect(attempt.c.recorder).toBe(false);
  expect(attempt.cues.has('RISE · REJOIN NORTH')).toBe(true);
});

it('retains a secured recorder and debrief across a later interruption', () => {
  const { c, p, sim } = fly('sol_drifter');
  const report = c.oceanCue;
  expect(report).toMatch(/^SAFE/);
  interruptChorus(p);
  chorusStep(sim, sim.step({ p: createEmptyRawKeys() }));
  expect(c.recorder).toBe(true);
  expect(c.oceanCue).toBe(report);
});

it('requires underwater support from the plume even after securing the recorder and pulling cleanly', () => {
  const { c, f, lift, nearest } = fly('stardust', 'early', 19);
  expect(lift).toBe(true);
  expect(nearest).toBeGreaterThan(53);
  expect(f.medium).toBe('air');
  expect(c.recorder).toBe(false);
});


it('turns Stardust momentum into a stronger breach with a boosted vortex in the jet', () => {
  const rim = fly('stardust', '', 18, true), bare = fly('stardust', '', 18, false);
  expect(rim.charge).toBeCloseTo(bare.charge, 6);
  expect(rim.liftSpeed).toBeGreaterThan(bare.liftSpeed + .3);
  expect(rim.c.recorder).toBe(true);
});

it('discards a brief assisted ascent when the pilot dives again and breaches far downstream', () => {
  const attempt = fly('stardust', 'abort');
  expect(attempt.lift).toBe(true);
  expect(attempt.supported).toBeGreaterThanOrEqual(12);
  expect(attempt.descending).toBeGreaterThan(70);
  expect(attempt.breach).toBeGreaterThan(100);
  expect(attempt.c.recorder).toBe(false);
});

it.each([true, false])('respects held dive intent after Stardust settles to plane (hold %s)', held => {
  const sim = new FluidSimEngine(441), world = region('twin_mirrors');
  const spawn: CraftSpawnConfig = {
    id: 'p', tier: 'stardust', name: 'Pilot', isPlayer: true, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!);
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  const p = sim.getPlayer()!, f = p.flight!;
  f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  let wet = Infinity, depth = 0, splashes = 0;
  for (let i = 1; i <= 250; i++) {
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', pitchDown: i >= 85 && (held || i < 95),
    } });
    chorusStep(sim, s);
    if (s.recentWaterSplash) splashes++;
    if (f.medium !== 'air') wet = Math.min(i, wet);
    depth = Math.max(depth, f.depthM);
    if (i < 96) expect(f.medium).toBe('air');
  }
  expect(splashes).toBe(1);
  if (held) {
    expect(wet).toBeLessThanOrEqual(135);
    expect(depth).toBeGreaterThan(4);
  } else {
    expect(wet).toBe(Infinity);
  }
});

// Start in the same current, then fly entirely from the cues after entry.
// Delay control changes by a realistic reaction and sample at the waterline.
function breach(
  tier: CraftTierId, assist: 'left' | 'right' | 'straight' | 'plain' | 'boost' | 'late',
  reaction: number, matchedRelease?: number, offshore = false, phase = 0
) {
  const sim = new FluidSimEngine(441), world = region('twin_mirrors');
  const spawn: CraftSpawnConfig = {
    id: 'p', tier, name: 'Pilot', isPlayer: true, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
  };
  recorderApproach(spawn, world.terrainConfig.waterLevel!, offshore);
  sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
  if (phase) sim.simTime = phase / 120;
  const p = sim.getPlayer()!, f = p.flight!, c = f.chorus = new ChorusFlight('practice', 'twin_mirrors');
  c.openWater = offshore;
  let push = Infinity, coast = Infinity, face = 0, enteredAt = 0, beaconTicks = 0, uninterrupted = 0;
  let pull = Infinity, deploy = Infinity, release = matchedRelease ?? Infinity, level = Infinity;
  let peak = 0, minCharge = 1, exitTick = 0, sawCatch = false, peakCue = '';
  let rise = 0, slide = 0, forward = 0, charge = 1;
  const star = tier === 'stardust', jet = tier === 'velvet_saucer';
  for (let i = 0; i < (offshore ? 2850 : 1280); i++) {
    if (c.oceanCue === 'PULL UP AT VENT') pull = Math.min(pull, i + reaction);
    if (assist !== 'plain' && c.oceanCue.includes('SPACE')) deploy = Math.min(deploy, i + reaction);
    if (!matchedRelease && deploy <= i && c.oceanCue.startsWith('RELEASE')) release = Math.min(release, i + reaction);
    if (c.oceanCue === 'LOWER NOSE GENTLY') level = Math.min(level, i + reaction);
    const engaged = i >= deploy && i < release;
    const diving = i >= push && i < coast;
    const s = sim.step({ p: {
      ...createEmptyRawKeys(), throttleMode: 'persistent',
      throttleUp: offshore ? diving : i >= 18 && i < 101,
      pitchDown: (offshore ? diving : i >= 18 && i < (star ? 48 : 65)) || (i >= level && i < level + reaction + 4),
      pitchUp: i >= pull && i < release,
      signature: engaged && assist !== 'boost' && (assist !== 'late' || i >= deploy + 36),
      boost: star && engaged,
      yawLeft: jet && engaged && assist === 'left', yawRight: jet && engaged && assist === 'right',
    } });
    chorusStep(sim, s);
    if (offshore) {
      const action = timedAction(instruments(s, p));
      if (action.includes('SHIFT')) push = Math.min(push, i + reaction + 1);
      if (Number.isFinite(push) && !enteredAt && f.medium === 'air') {
        expect(c.oceanCue).toContain('SHIFT');
        uninterrupted++;
      }
      if (action === 'RELEASE · RIDE CURRENT') coast = Math.min(coast, i + reaction + 1);
      if (s.recentWaterSplash && !enteredAt) {
        enteredAt = p.pos.z;
        face = p.pos.y - world.terrainConfig.waterLevel! - 2.8;
      }
      if (c.oceanCue.startsWith('BEACON')) beaconTicks++;
    }
    if (c.oceanCue === 'SPACE · CATCH JET') sawCatch = true;
    if (c.oceanCue.startsWith('RELEASE · RING ')) peakCue = c.oceanCue;
    if (i >= deploy && !exitTick) {
      peak = Math.max(peak, p.aero.gLoad);
      minCharge = Math.min(minCharge, p.aero.boostCharge!);
    }
    if (c.coupled && f.medium === 'air' && !rise) {
      exitTick = i;
      rise = p.vel.y;
      slide = vDot(p.vel, bodyAxes(p.quat).right);
      forward = -p.vel.z;
      charge = p.aero.boostCharge!;
    }
    if (c.recorder) break;
  }
  if (assist !== 'plain') {
    expect(release - deploy).toBeGreaterThan(32);
    expect(release - deploy).toBeLessThan(80);
  }
  expect(c.recorder).toBe(true);
  return { rise, slide, forward, charge, level, release, report: c.oceanCue,
    peak, minCharge, exitTick, sawCatch, peakCue, enteredAt, face, beaconTicks, uninterrupted };
}

it('trades forward speed for a stronger flapped exit and records the actual launch', () => {
  const snap = breach('sol_drifter', 'straight', 24);
  const still = breach('sol_drifter', 'plain', 24, snap.release);
  expect(snap.rise).toBeGreaterThan(still.rise + 2);
  expect(snap.forward).toBeLessThan(still.forward - 3);
  expect(snap.report).toBe('SAFE · FLAPS ' + snap.rise.toFixed(1) + 'M/S');
});

it('coaches the nose down after either vectored exit and measures signed slide', () => {
  const left = breach('velvet_saucer', 'left', 24), right = breach('velvet_saucer', 'right', 29);
  expect(left.slide).toBeLessThan(-5);
  expect(right.slide).toBeGreaterThan(5);
  expect(left.report).toBe('SAFE · LEFT ' + (-left.slide).toFixed(1) + 'M/S');
  expect(right.report).toBe('SAFE · RIGHT ' + right.slide.toFixed(1) + 'M/S');
  expect(Math.max(left.level, right.level)).toBeLessThan(850);
});

it('draws charge on the vortex exit and lets Stardust trim itself after a late release', () => {
  const ring = breach('stardust', 'straight', 34);
  const still = breach('stardust', 'plain', 34, ring.release);
  expect(ring.rise).toBeGreaterThan(still.rise + 5);
  expect(ring.charge).toBeLessThan(still.charge - .03);
  expect(ring.report).toBe('SAFE · RING ' + ring.rise.toFixed(1) + 'M/S');
  expect(ring.level).toBe(Infinity);
});


it('catches more of the rising jet when the rim opens early in the same boost pulse', () => {
  const ring = breach('stardust', 'straight', 24);
  const boost = breach('stardust', 'boost', 24, ring.release);
  const late = breach('stardust', 'late', 24, ring.release);
  expect(ring.rise).toBeGreaterThan(boost.rise + 2);
  expect(ring.rise).toBeGreaterThan(late.rise + 1);
  expect(ring.exitTick).toBeLessThan(boost.exitTick - 8);
  expect(ring.peak).toBeGreaterThan(boost.peak + 1.5);
  expect(ring.peakCue).toBe('RELEASE · RING ' + ring.peak.toFixed(1) + 'G');
  expect(ring.minCharge).toBeCloseTo(boost.minCharge, 6);
  expect(late.minCharge).toBeCloseTo(boost.minCharge, 6);
  expect(boost.sawCatch && late.sawCatch).toBe(true);
  expect(boost.report).toContain('SAFE · RISE');
});

it('gives a southbound vent bearing after a missed pull without awarding an exit', () => {
  const { c, cues, f } = fly('stardust', 'sink', 20);
  expect(c.coupled).toBe(true);
  expect(f.medium).toBe('submerged');
  expect(cues.has('PULL UP AT VENT')).toBe(true);
  expect([...cues].some(cue => cue.startsWith('AIM 14M · '))).toBe(true);
  expect(c.oceanCue).toMatch(/^TURN BACK · VENT 1[78]\d°$/);
  expect(c.recorder).toBe(false);
});


it.each(['sol_drifter','velvet_saucer','stardust'] as const)(
  'cuts through the offshore swell and follows the beacon to a clean %s recovery', tier => {
    const route = breach(tier, tier === 'velvet_saucer' ? 'left' : 'straight', 24, undefined, true);
    expect(route.enteredAt).toBeGreaterThan(750);
    expect(route.face).toBeGreaterThan(1.6);
    expect(route.beaconTicks).toBeGreaterThan(600);
    expect(route.report).toContain('SAFE');
  });


it('gives Sol enough lead to cut a receding face and holds the command until entry', () => {
  const shifted = breach('sol_drifter', 'straight', 24, undefined, true, 160);
  expect(shifted.face).toBeGreaterThan(2.8);
  expect(shifted.uninterrupted).toBeGreaterThan(55);
  expect(shifted.report).toContain('SAFE');
});
