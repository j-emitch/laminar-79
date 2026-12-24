import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { region, transfer } from '../src/campaign/expedition';
import { retryApproach } from '../src/campaign/flightLessons';
import { expeditionSky } from '../src/render/expeditionSky';
import { FlightJudge } from '../src/sim/flightJudge';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, FIXED_DT } from '../src/sim/engine';
import { adjacentWorld, FLIGHT_WORLDS, flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { bodyAxes, qFromAxisAngle, qMul, vec3 } from '../src/sim/math';
import { containRegion, REGION_RADIUS } from '../src/sim/passage';

function launch(world: FlightWorld = 'calibration', expedition = true) {
  const sim = new FluidSimEngine(1979);
  const enc = expedition ? region(world) : ENCOUNTERS.find(e => e.id === world)!;
  sim.initWorld({ ...enc, encounterId: world, expedition, spawns: [{
    id: 'p', name: 'Pilot', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    upgrades: { governorStripped: false, harmonicCapacitor: false, counterRotatingRotor: false, vortexSculptor: false },
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  return sim;
}

const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' } as const;

describe('Expedition passage', () => {
  it.each(FLIGHT_WORLDS)('assigns %s to sorties and separates their objectives', world => {
    const sortie = launch(world, false);
    expect(flightOf(sortie.getPlayer()!)).toMatchObject({ world, expedition: false });
    const sim = launch(world);
    expect(sim.getEnemies()).toHaveLength(0);
    expect(sim.step({}).tutorialStep).toBe(-1);
    expect(sim.encounter).toMatchObject({ phase: 'active', calibrationRings: [], skylabActive: false });
  });

  it.each([true, false])('flies through the old ceiling and resolves the approach (abort %s)', abort => {
    const sim = launch();
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    let peak = 0;
    for (let i = 0; i < 120 * 25 && f.transit < 1; ++i) {
      const t = i * FIXED_DT;
      sim.step({ p: { ...keys, throttleUp: true, boost: t > 1 && t < 4,
        pitchUp: t > 1 && t < 2, pitchDown: t >= 14 && t < 16.45,
        yawRight: abort && t >= 19 && t < 21 } });
      peak = Math.max(peak, f.transit);
    }
    expect(p.pos.y).toBeGreaterThan(1100);
    expect(peak).toBeGreaterThan(0.4);
    expect(transfer(sim)?.id).toBe(abort ? undefined : 'twin_mirrors');
    if (abort) expect(f.destination).toBeNull();
    else {
      for (let i = 0; i < 120 * 8; i++) sim.step({ p: { ...keys, pitchDown: i < 60 } });
      expect(sim.getPlayer()!.pos.y).toBeLessThan(1100);
      expect(sim.getPlayer()!.flowSample.density).toBeGreaterThan(0);
    }
  }, 15_000);

  it('recedes smoothly on a late breakaway without lending progress to the next approach', () => {
    const sim = launch();
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    let sky = expeditionSky(sim);
    let peak = 0;
    let abort = -1;
    let reacquired = false;
    for (let i = 0; i < 120 * 25; i++) {
      const t = i / 120;
      const previous = f.transit;
      sim.step({ p: { ...keys, throttleUp: true, boost: t > 1 && t < 4,
        pitchUp: t > 1 && t < 2, pitchDown: t > 14 && t < 16.44,
        yawRight: t > 20.9 && abort < 0, yawLeft: abort >= 0 && i - abort < 135 } });
      sky.update(p.pos);
      const shown = sky.mesh.material.uniforms.uProgress.value;
      if (previous > 0.8 && !f.destination && abort < 0) {
        peak = previous;
        abort = i;
        expect(f.transit).toBe(0);
        expect(transfer(sim)).toBeNull();
        expect(shown).toBeCloseTo(previous);
        expect(sky.mesh.material.uniforms.uDirection.value).toBe(-1);
        sky.mesh.geometry.dispose();
        sky.mesh.material.dispose();
        sky = expeditionSky(sim, sky.motion);
      }
      if (abort < 0) continue;
      if (i === abort + 15) {
        expect(shown).toBeLessThan(peak);
        expect(shown).toBeGreaterThan(0.9 * peak);
      }
      if (!reacquired && f.destination) {
        expect(f.transit).toBeLessThan(0.003);
        expect(shown).toBeGreaterThan(f.transit);
        reacquired = true;
      }
      if (i > abort + 150) expect(shown).toBe(f.transit);
    }
    expect(peak).toBeGreaterThan(0.85);
    expect(reacquired).toBe(true);
    sky.mesh.geometry.dispose();
    sky.mesh.material.dispose();
  });

  it.each([1, -1] as const)('flies a continuous eight-leg circuit with keys only, direction %i', direction => {
    const sim = launch();
    const reverse = direction < 0;
    const visits: FlightWorld[] = [];
    let descended = false;
    let high = false;
    for (let i = 0; i < 120 * 280 && visits.length < FLIGHT_WORLDS.length; i++) {
      const t = i / 120;
      const p = sim.getPlayer()!;
      const input = { ...keys, throttleUp: true, boost: t > 1 && t < 4, pitchUp: t > 1 && t < 2,
        pitchDown: reverse ? (t >= 14 && t < 16) || (t > 24 && t < 24.6) : t >= 14 && t < 16.45,
        yawRight: reverse && t >= 17 && t < 21.4, yawLeft: false, rollRight: false, rollLeft: false };
      if (visits.length) {
        // A test pilot follows the attitude indicator. Dive to rearm, climb through
        // the atmosphere, level the wings in space and dip toward the next disc.
        const rearmAlt = Math.round(sim.atmoProfile.karmanAltitudeM * (850 / 1200));
        const spaceClimb = sim.atmoProfile.karmanAltitudeM + 200;
        if (p.pos.y < rearmAlt) descended = true;
        if (descended && p.pos.y > spaceClimb) high = true;
        const { forward, right } = bodyAxes(p.quat);
        const aim = !descended ? -0.36 : high ? -0.22 : 0.32;
        const pitch = aim - forward.y - (p.pos.y < sim.atmoProfile.karmanAltitudeM - 100 ? 0.48 : 0.2) * p.omega.x;
        input.pitchDown = pitch < -0.07;
        input.pitchUp = pitch > 0.07;
        if (p.pos.y > sim.atmoProfile.karmanAltitudeM - 50) {
          const bank = right.y + p.omega.z * 0.25;
          const wrongHemisphere = direction * forward.z > 0;
          const drift = wrongHemisphere ? 1 : direction * forward.x - p.omega.y * 0.25;
          input.rollRight = bank > 0.07;
          input.rollLeft = bank < -0.07;
          input.yawRight = drift < -0.07;
          input.yawLeft = drift > 0.07;
        }
      }
      sim.step({ p: input });
      if (flightOf(p).transit !== 1) continue;
      expect(transfer(sim)).not.toBeNull();
      visits.push(flightOf(sim.getPlayer()!).world);
      descended = high = false;
    }
    const expected = FLIGHT_WORLDS.slice(1);
    expect(visits).toEqual([...(reverse ? expected.reverse() : expected), 'calibration']);
    expect(sim.encounter).toMatchObject({ phase: 'active', xpEarned: 0, creditsEarned: 0 });
  }, 45_000);

  it.each([1, -1] as const)('crosses all eight boundaries in direction %i without resetting the craft', direction => {
    const sim = launch();
    let world: FlightWorld = 'calibration';
    for (let leg = 0; leg < FLIGHT_WORLDS.length; leg++) {
      const p = sim.getPlayer()!;
      // Isolate each approach. Fly the entire passage at the normal tick rate.
      p.pos = vec3(0, 1800, 0);
      p.vel = vec3(0, -24, -120 * direction);
      p.quat = qMul(qFromAxisAngle(vec3(0, 1), direction === 1 ? 0 : Math.PI), qFromAxisAngle(vec3(1), -0.2));
      p.controls.throttle = p.controls.throttleLever = 0.85;
      sim.passage.inbound = false;
      const f = flightOf(p);
      for (let i = 0; i < 1200 && f.transit < 1; i++) sim.step({ p: keys });
      world = adjacentWorld(world, direction);
      expect(f.destination).toBe(world);
      expect(Math.abs(p.pos.z)).toBeGreaterThanOrEqual(900);
      f.chart.discoveries = ['calibration'];
      f.reserve = 0.19;
      f.carve = 'released';
      f.pilotG = -2;
      p.harmony = 28;
      p._physiology!.cerebralPerfusion = 0.46;
      p._propulsion!.boostCharge = 0.09;
      p._propulsion!.boostOverheated = true;
      p.lockedTargetId = 'old';
      sim.encounter.hudDisabledPureFlow = true;
      const snapshot = structuredClone(p);
      const tick = sim.tickCount;
      expect(transfer(sim)?.id).toBe(world);
      const n = sim.getPlayer()!;
      expect(sim.tickCount).toBe(tick);
      expect(n).toMatchObject({ vel: snapshot.vel, quat: snapshot.quat, omega: snapshot.omega,
        controls: snapshot.controls, harmony: 28, maxHarmony: 100, _physiology: snapshot._physiology,
        _propulsion: snapshot._propulsion, prevPos: n.pos, lockedTargetId: null, _prevLeftTip: null });
      expect(n.pos.y).toBe(snapshot.pos.y);
      expect(n.pos.y - sim.terrain.heightAt(n.pos.x, n.pos.z)).toBeGreaterThan(500);
      expect(n.aero.localG).toBe(sim.gravity.sample(n.pos).localG);
      expect(flightOf(n)).toMatchObject({ world, reserve: 0.19, pilotG: -2, carve: 'ready',
        chart: snapshot.flight!.chart, destination: null, transit: 0 });
      expect(sim.encounter).toMatchObject({ phase: 'active', hudDisabledPureFlow: true, xpEarned: 0, creditsEarned: 0 });
      expect(transfer(sim)).toBeNull();
      sim.step({ p: keys });
      expect(flightOf(n).destination).toBeNull();
      expect(n._propulsion!.boostCharge).toBeLessThan(0.1);
    }
    expect(world).toBe('calibration');
  });

  it('transfers directly to non-circuit worlds via targetWorld and deliberate steady alignment', async () => {
    const { getOrbitalDestinations } = await import('../src/sim/passage');
    const sim = launch('calibration');
    const p1 = sim.getPlayer()!;
    const f1 = flightOf(p1);
    const vulcanBearing = getOrbitalDestinations('calibration').find(d => d.world === 'vulcan_caldera')!;
    expect(vulcanBearing.isCircuitNorth).toBe(false);
    expect(vulcanBearing.isCircuitSouth).toBe(false);
    const bx = Math.sin(vulcanBearing.bearingRad);
    const bz = -Math.cos(vulcanBearing.bearingRad);
    f1.targetWorld = 'vulcan_caldera';
    p1.pos = vec3(0, 1800, 0);
    p1.vel = vec3(bx * 120, -24, bz * 120);
    p1.quat = qMul(qFromAxisAngle(vec3(0, 1), -vulcanBearing.bearingRad), qFromAxisAngle(vec3(1), -0.2));
    p1.controls.throttle = p1.controls.throttleLever = 0.85;
    for (let i = 0; i < 1200 && f1.transit < 1; i++) sim.step({ p: keys });
    expect(f1.destination).toBe('vulcan_caldera');
    expect(transfer(sim)?.id).toBe('vulcan_caldera');

    // Now test deliberate steady heading auto-lock (without targetWorld) from vulcan_caldera -> borealis_fjord?
    // Check whichever world sits on a non-circuit bearing from vulcan_caldera
    const p2 = sim.getPlayer()!;
    const f2 = flightOf(p2);
    expect(f2.targetWorld ?? null).toBeNull();
    const nonCircuit = getOrbitalDestinations('vulcan_caldera').find(
      d => !d.isCircuitNorth && !d.isCircuitSouth && d.world === 'calibration'
    ) ?? getOrbitalDestinations('vulcan_caldera')[2];
    const nx = Math.sin(nonCircuit.bearingRad);
    const nz = -Math.cos(nonCircuit.bearingRad);
    sim.passage.inbound = false;
    p2.pos = vec3(0, 1800, 0);
    p2.omega = vec3(0, 0, 0);
    p2.vel = vec3(nx * 120, 0, nz * 120);
    p2.quat = qFromAxisAngle(vec3(0, 1), -nonCircuit.bearingRad);
    p2.controls.throttle = p2.controls.throttleLever = 0.85;
    for (let i = 0; i < 1500 && f2.transit < 0.99; i++) sim.step({ p: keys });
    expect(f2.destination).toBe(nonCircuit.world);
    p2.quat = qMul(qFromAxisAngle(vec3(0, 1), -nonCircuit.bearingRad), qFromAxisAngle(vec3(1), -0.2));
    p2.vel = vec3(nx * 120, -24, nz * 120);
    for (let i = 0; i < 120 && f2.transit < 1; i++) sim.step({ p: keys });
    expect(transfer(sim)?.id).toBe(nonCircuit.world);
  });

  it.each([1, -1] as const)('keeps the arrival disc fixed when relighting after a reversal north/south %i', direction => {
    const sim = launch();
    const p = sim.getPlayer()!;
    p.pos = vec3(0, 1800, 0);
    p.vel = vec3(0, -24, -120 * direction);
    p.quat = qMul(qFromAxisAngle(vec3(0, 1), direction === 1 ? 0 : Math.PI), qFromAxisAngle(vec3(1), -0.2));
    p.controls.throttle = p.controls.throttleLever = 0.85;
    for (let i = 0; i < 1200 && flightOf(p).transit < 1; i++) sim.step({ p: keys });
    expect(transfer(sim)).not.toBeNull();
    const inbound = sim.getPlayer()!;
    expect(sim.passage.inbound).toBe(true);
    for (let i = 0; i < 800; i++) sim.step({ p: { ...keys, throttleUp: true, yawRight: i < 517 } });
    expect(inbound.vel.z * direction).toBeGreaterThan(0);
    expect(inbound.pos.y).toBeGreaterThan(1200);
    sim.setLightingPreset('alpenglow');
    const sky = expeditionSky(sim);
    sky.update(inbound.pos);
    expect(sky.mesh.material.uniforms.uDirection.value).toBe(-direction);
    sky.mesh.geometry.dispose();
    sky.mesh.material.dispose();
  });

  it.each(FLIGHT_WORLDS)('cannot harvest air or accrete ice in %s vacuum', world => {
    const sim = launch(world);
    const p = sim.getPlayer()!;
    p.pos = vec3(0, 1800, 0);
    p.vel = vec3(0, 0, -120);
    p.quat = qFromAxisAngle(vec3(0, 1), 0);
    p.controls.throttle = p.controls.throttleLever = 1;
    p._icingFactor = 0.2;
    sim.step({ p: keys });
    expect(p.aero.icingFactor).toBeGreaterThan(0.18);
    expect(p._avionics!.pitotIceBlockage).toBe(0);
    for (let i = 1; i < 1200; i++) sim.step({ p: keys });
    expect(p.flowSample.density).toBe(0);
    expect(p.aero).toMatchObject({ frostOnGlass: 0, icingFactor: 0, humidity: 0,
      laminarFlowScore: 0, boostHarvestRate: 0 });
    expect(p._avionics!.pitotIceBlockage).toBe(0);
    expect(flightOf(p).transit).toBe(0.99);
    expect(transfer(sim)).toBeNull();
  });

  it('bounds re-entry over rendered terrain and allows distant flight', () => {
    const p = launch().getPlayer()!;
    p.pos = vec3(0, 500, -2800);
    p.vel = vec3(0, 0, -140);
    containRegion(p, FIXED_DT);
    expect(p.vel.z).toBe(-140);
    p.pos.z = -12000;
    containRegion(p, FIXED_DT);
    expect(p.pos.z).toBe(-REGION_RADIUS);
    expect(p.prevPos).toEqual(p.pos);
  });
});

describe('Expedition discoveries', () => {
  it.each(FLIGHT_WORLDS.filter(w => w !== 'twin_mirrors'))('checks physical conditions at the %s line, once only', world => {
    const sim = launch(world);
    const survey = sim.survey!;
    if (world === 'roche_slingshot') {
      expect(survey.available).toBe(false);
      sim.simTime = 11;
      sim.gravity.step(sim.simTime);
      survey.move(sim);
    }
    const p = sim.getPlayer()!;
    const f = flightOf(p);
    const hits: boolean[] = [];
    for (let pass = 0; pass < 2; pass++) {
      for (const mark of survey.marks) {
        const { x, y, z } = mark;
        expect(survey.available).toBe(true);
        expect(sim.terrain.heightAt(x, z)).toBeLessThan(y - 5);
        p.pos = vec3(x, y, z);
        p.prevPos = { ...p.pos };
        expect(survey.step(sim, p, false)).toBe(false);
        const south = world === 'free_flight';
        p.vel = vec3(0, 0, south ? 70 : -70);
        p.quat = qFromAxisAngle(vec3(0, 1), south ? Math.PI : 0);
        const count = f.chart.discoveries.length;
        sim.step({ p: keys });
        hits.push(f.chart.discoveries.length > count);
      }
      expect(f.chart.discoveries).toEqual([world]);
    }
    expect(hits.filter(Boolean)).toHaveLength(1);
    expect(f.chart.qualifications).toEqual([]);
    expect(sim.encounter.phase).toBe('active');
  });

  it('requires a real dive and charts the vent only once across two approaches', () => {
    const sim = launch('twin_mirrors');
    const p = sim.getPlayer()!;
    const flight = flightOf(p);
    const judge = new FlightJudge();
    flight.chart.qualifications.push('ridge');
    const writes: number[] = [];
    for (const dive of [false, true, true]) {
      expect(retryApproach(sim, judge)).toBe(true);
      const before = flight.chart.discoveries.length;
      for (let i = 0; i < 620; i++) {
        sim.step({ p: { ...keys, pitchDown: dive && i >= 18 && i < 71, throttleUp: i >= 18 && i < 103 } });
      }
      writes.push(flight.chart.discoveries.length - before);
    }
    expect(writes).toEqual([0, 1, 0]);
    expect(flight.chart.discoveries).toEqual(['twin_mirrors']);
  });

  it('keeps moving dust on the active updraft without mutating the campaign', () => {
    const sim = launch('grand_harmonic');
    const column = sim.flowField.thermals.find(t => t.id === 'playa_spiral')!;
    const start = column.x;
    sim.simTime = 10;
    sim.step({});
    expect(column.x).not.toEqual(start);
    expect(sim.survey!.target).toMatchObject({ x: column.x, z: column.z });
    expect(launch('grand_harmonic', false).flowField.thermals.some(t => t.id === column.id)).toBe(false);
  });
});
