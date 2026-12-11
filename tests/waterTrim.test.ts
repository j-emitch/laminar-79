import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { retryApproach } from '../src/campaign/flightLessons';
import { instruments } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { flightOf } from '../src/sim/flightMastery';
import { bodyAxes, qFromAxisAngle, vec3 } from '../src/sim/math';
import type { CraftTierId, RawKeyState } from '../src/sim/types';

const routes = [
  ['twin_mirrors', 0, 400],
  ['velvet_shear', 160, 800],
  ['free_flight', 0, 990],
] as const;

function launch(tier: CraftTierId, [id, x, z]: typeof routes[number], retry = false) {
  const sim = new FluidSimEngine(1979);
  const world = region(id);
  sim.initWorld({
    ...world, expedition: true, encounterId: id, spawns: [{
      id: 'pilot', name: 'Pilot', isPlayer: true, tier, autoTrim: retry,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
      pos: retry ? world.playerSpawnPos : vec3(x, world.terrainConfig.waterLevel! + 4, z),
      vel: retry ? world.playerSpawnVel : vec3(0, -9, -74),
      quat: retry ? undefined : qFromAxisAngle(vec3(1, 0, 0), -0.1),
    }],
  });
  const p = sim.getPlayer()!, f = flightOf(p);
  const judge = new FlightJudge();
  if (retry) {
    f.chart.qualifications.push('ridge');
    expect(retryApproach(sim, judge)).toBe(true);
  }
  function tick(input: Partial<RawKeyState>) {
    const s = sim.step({ pilot: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...input } });
    if (retry) judge.step(p, s);
    return s;
  }
  return { p, f, tick };
}

describe.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('%s submerged trim', tier => {
  for (const route of routes) {
    it(`changes attitude and depth in both directions on ${route[0]}`, () => {
      function run(trim: number) {
        const { p, f, tick } = launch(tier, route);
        let hits = 0;
        for (let i = 0; i < 230; i++) {
          const s = tick({
            throttleUp: i < 84, pitchDown: i < 22,
            trimUp: i >= 110 && trim > 0, trimDown: i >= 110 && trim < 0,
          });
          if (s.recentTerrainScrape) hits++;
        }
        expect(hits).toBe(0);
        expect(f.medium).toBe('submerged');
        const result = { depth: f.depthM, pitch: bodyAxes(p.quat).forward.y, climb: p.vel.y };
        tick({ trimReset: true });
        expect(p.controls.trimPitch).toBe(0);
        expect(p.controls.trimWheelAngle).toBeCloseTo(0);
        return result;
      }
      const down = run(-1), neutral = run(0), up = run(1);
      for (const [lower, higher] of [[down, neutral], [neutral, up]]) {
        expect(higher.depth).toBeLessThan(lower.depth - 0.08);
        expect(higher.pitch).toBeGreaterThan(lower.pitch + 0.01);
        expect(higher.climb).toBeGreaterThan(lower.climb + 0.35);
      }
    });
  }

  it('holds a chosen descent attitude hands-off until auto-trim levels the hull', () => {
    const { p, f, tick } = launch(tier, routes[0]);
    for (let i = 0; i < 240; i++) {
      tick({
        throttleUp: i < 84, pitchDown: i < 22,
        cycleFlightLaw: i >= 110 && p.controls.flightLaw !== 'TRIM_HOLD',
      });
    }
    expect(f.medium).toBe('submerged');
    expect(p.controls._holdPitchRad).toBeLessThan(-0.09);
    expect(Math.abs(bodyAxes(p.quat).forward.y - Math.sin(p.controls._holdPitchRad!))).toBeLessThan(0.015);
    for (let i = 0; i < 140; i++) tick({ trimReset: i === 0 });
    expect(p.controls._holdPitchRad).toBe(0);
    expect(Math.abs(bodyAxes(p.quat).forward.y)).toBeLessThan(0.03);
    expect(f.bottomClearanceM).toBeGreaterThan(3);
  });

  it('keeps pre-entry air trim and earns the breach after repeated underwater auto-trim', () => {
    const { p, f, tick } = launch(tier, routes[0], true);
    const trim = p.controls.trimPitch, wheel = p.controls.trimWheelAngle;
    let pull = Infinity, resets = 0, splashes = 0, hits = 0;
    for (let i = 0; i < 1300 && !f.chart.qualifications.includes('breach'); i++) {
      const trimReset = f.medium === 'submerged' && i % 6 === 0;
      const s = tick({
        throttleUp: i >= 16 && i < 101, pitchDown: i >= 21 && i < 64,
        trimReset, pitchUp: i >= pull && i < pull + 76,
      });
      if (f.cue === 'PULL UP AT VENT' && !instruments(s, p).hazard) pull = Math.min(pull, i + 25);
      if (trimReset) resets++;
      if (s.recentTerrainScrape) hits++;
      if (s.recentWaterSplash) splashes++;
    }
    expect(resets).toBeGreaterThan(50);
    expect([splashes, hits]).toEqual([1, 0]);
    expect(f.chart.qualifications).toEqual(['ridge', 'breach']);
    expect(p.controls.trimPitch).toBe(trim);
    expect(p.controls.trimWheelAngle).toBeCloseTo(wheel);
  });
});
