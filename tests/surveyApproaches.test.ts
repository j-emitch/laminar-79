import { expect, it } from 'vitest';
import { createDefaultDossier, saveChartChanges } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { expeditionVector } from '../src/campaign/routeBoard';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { flightOf, type FlightWorld } from '../src/sim/flightMastery';
import { bodyAxes, qFromAxisAngle, vec3 } from '../src/sim/math';

// Each flight starts outside the survey volume. No state writes or clock jumps
// after the approach spawn. The live judge and chart consume every fixed step.
function approach(world: FlightWorld, x: number, y: number, z: number, vz: number, seconds: number) {
  const sim = new FluidSimEngine(1979);
  const dossier = createDefaultDossier();
  const judge = new FlightJudge();
  const keys = createEmptyRawKeys();
  sim.initWorld({ ...region(world), encounterId: world, expedition: true, arrivalTick: 120 * seconds,
    spawns: [{
      id: 'p', name: 'Pilot', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
      upgrades: dossier.upgrades, pos: vec3(x, y, z), vel: vec3(0, world === 'twin_mirrors' ? -4 : 0, vz),
      quat: qFromAxisAngle(vec3(0, 1), vz > 0 ? Math.PI : 0),
    }] });
  const p = sim.getPlayer()!;
  const f = flightOf(p);
  let contacts = 0;
  let writes = 0;
  let first = '';
  let closest = Infinity;
  let previewDistance = Infinity;
  for (let i = 0; i < (world === 'free_flight' ? 1900 : 720); i++) {
    const channel = world === 'twin_mirrors';
    const south = world === 'free_flight';
    const descending = p.pos.z >= -130;
    const height = descending ? 270 - 0.24 * (p.pos.z + 130) : 270;
    const pitch = (height - p.pos.y) * 0.01 - (descending ? 0.22 : 0) - bodyAxes(p.quat).forward.y - p.omega.x * 0.35;
    const signals = sim.step({ p: { ...keys, throttleMode: 'persistent', throttleUp: channel && i >= 18 && i < 103,
      pitchDown: channel ? i >= 18 && i < 71 : south && pitch < -0.11, pitchUp: south && pitch > 0.11 } });
    judge.step(p, signals);
    const before = dossier.chart;
    saveChartChanges(p, dossier);
    if (before !== dossier.chart) writes++;
    if (!i) first = expeditionVector(sim);
    if (signals.recentTerrainScrape || signals.playerGlocActive) contacts++;
    if (world === 'roche_slingshot') {
      if (!sim.survey!.available) {
        const mark = sim.survey!.target;
        previewDistance = Math.min(previewDistance, Math.hypot(p.pos.x - mark.x, p.pos.y - mark.y, p.pos.z - mark.z));
      }
      const [a, b] = sim.gravity.bodies;
      if ((p.aero.tidalSaddleFactor ?? 0) > 0.25 && (p.aero.binaryTidalStrength ?? 0) > 0) {
        closest = Math.min(closest, Math.hypot((a.pos.x + b.pos.x) / 2 - p.pos.x, (a.pos.z + b.pos.z) / 2 - p.pos.z));
      }
    }
    if (f.chart.discoveries.length && world !== 'roche_slingshot') break;
  }
  expect(dossier.chart).toEqual(f.chart);
  expect(sim.encounter).toMatchObject({ phase: 'active', xpEarned: 0, creditsEarned: 0 });
  return { first, writes, contacts, closest, previewDistance, chart: dossier.chart };
}

it.each([
  [108, 215, 55, -75, 6],
  [40, 180, -940, 75, 33],
  [155, 150, 155, -75, 8],
  [-245, 157, 60, -75, 56],
])('charts the real Orion saddle from x=%i without following a single moon', (x, y, z, vz, start) => {
  const result = approach('roche_slingshot', x, y, z, vz, start);
  expect(result.closest).toBeLessThan(35);
  expect(result.chart.discoveries).toEqual(['roche_slingshot']);
  expect(result.writes).toBe(1);
  expect(result.first).toMatch(/^\d{3}° .*Saddle open/);
});

it('shows the next saddle before opening without awarding its preview', () => {
  const early = approach('roche_slingshot', 46, 263, 10, -80, 0);
  expect(early.previewDistance).toBeLessThan(20);
  expect(early.first).toMatch(/^000° .*Saddle in ~6 s/);
  expect(early.writes).toBe(0);
});

it('rejects a pass to the east of the moving saddle', () => {
  const miss = approach('roche_slingshot', 280, 215, 55, -75, 6);
  expect(miss.closest).toBeGreaterThan(70);
  expect(miss.writes).toBe(0);
});

it.each([
  ['calibration', 320, 226, -300, -75],
  ['twin_mirrors', 0, 46.5, 400, -62],
  ['grand_harmonic', 380, 175, 65, -80],
  ['velvet_shear', -60, 70, -55, -65],
  ['free_flight', -315, 275, -850, 84],
] as const)('flies the %s survey through the live fields', (world, x, y, z, vz) => {
  const result = approach(world, x, y, z, vz, 0);
  expect(result.first.length).toBeLessThan(76);
  expect(result.contacts).toBe(0);
  expect(result.chart).toEqual({ discoveries: [world], qualifications: [] });
  expect(result.writes).toBe(1);
});
