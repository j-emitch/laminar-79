import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier, loadDossier, saveDossier } from '../src/ai/dossier';
import { condition, mayRetry, retainCrew, FINISH, FlightTape, leg, readRescueLog, restoreCondition, sampleTick, type Direction, type Stamp } from '../src/campaign/rescueLog';
import { launchRescue } from '../src/campaign/rescue';
import { region } from '../src/campaign/expedition';
import { ChorusFlight } from '../src/sim/chorus';
import { FluidSimEngine } from '../src/sim/engine';
import { flightOf, QUALIFICATIONS } from '../src/sim/flightMastery';

const player = { support: 0.32, harmony: 81, charge: 0.05, hot: true };
const wing = { ...player, harmony: 44 };
function stamps(d: Direction): Stamp[] {
  return Array.from({length: FINISH}, (_, i) => {
    const current = leg(d, i);
    return {
      mark: current.mark, player, wing: d === 'reverse' || i >= 3 ? wing : undefined,
      route: current.maneuver === 'divide' && !current.crossing ? 'coast' : undefined,
    };
  });
}

function start() {
  const sim = new FluidSimEngine(1979);
  const enc = region('calibration');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'player', name: 'Operator', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    upgrades: createDefaultDossier().upgrades, pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  const craft = sim.getPlayer()!;
  flightOf(craft).chorus = new ChorusFlight('practice', 'calibration');
  return { sim, craft };
}

describe('Chorus checkpoint log', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reloads after every objective and crossing without overwriting solo unlocks', () => {
    let raw = '';
    vi.stubGlobal('localStorage', { getItem: () => raw, setItem: (_key: string, value: string) => { raw = value; } });
    const d = createDefaultDossier();
    d.chart.qualifications = [...QUALIFICATIONS];
    d.completedEncounters = ['calibration'];
    d.credits = 1807;
    for (const dir of ['rescue', 'reverse'] as const) {
      for (const stamp of stamps(dir)) {
        d.chorus[dir].push(stamp);
        saveDossier(d);
        expect(loadDossier()).toEqual(d);
      }
    }
    d.chart.qualifications.pop();
    saveDossier(d);
    expect(loadDossier().chorus).toEqual({ rescue: [], reverse: [] });
  });

  it('truncates at a forged crossing, missing partner, invalid route or impossible condition', () => {
    for (const [i, patch] of [
      [1, { mark: 'to-roche_slingshot' }], [3, { wing: null }], [5, { wing: undefined }],
      [6, { player: {...player, charge: Infinity} }], [10, { route: 'free' }], [12, { wing: {...wing, harmony: 0} }],
    ] as const) {
      const rescue = stamps('rescue');
      Object.assign(rescue[i], patch);
      const log = readRescueLog({rescue, reverse: stamps('reverse')}, true);
      expect(log.rescue).toHaveLength(i);
      expect(log.reverse).toHaveLength(0);
    }
  });

  it('validates both pilots at the ice arch on first flights and reruns without restricting the coast', () => {
    const cool = { support: 0.350001, harmony: 40, charge: 0, hot: false };
    for (const d of ['rescue', 'reverse'] as const) {
      const at = d === 'rescue' ? 10 : 2;
      const route = stamps(d);
      const saved = { rescue: stamps('rescue'), reverse: stamps('reverse') };
      const read = () => readRescueLog({ ...saved, [d]: route }, true);
      expect(read()[d]).toEqual(route); // both hot and depleted, flying the sea arch
      route[at] = { mark: 'divide', player: cool, wing: cool, route: 'pass' };
      expect(read()[d]).toEqual(route);
      for (const pilot of ['player', 'wing'] as const) {
        for (const invalid of [{ support: 0.35 }, { hot: true }, { harmony: 39.99 }]) {
          route[at][pilot] = { ...cool, ...invalid };
          const prefix = route.slice(0, at);
          expect(read()[d]).toEqual(prefix);
          const rerun = readRescueLog({ ...saved, rerun: { [d]: route.slice(0, at + 1) } }, true);
          expect(rerun.rerun?.[d]).toEqual(prefix);
          expect(rerun.rescue).toEqual(saved.rescue);
          expect(rerun.reverse).toEqual(saved.reverse);
          route[at][pilot] = cool;
        }
      }
    }
  });

  it('restores heat and depleted support at approach launch and limits recorded telemetry', () => {
    const { craft, sim } = start();
    restoreCondition(craft, player);
    expect(condition(craft)).toEqual(player);
    const recorder = new FlightTape();
    for (let i = 1; i <= 3000; i++) {
      sim.step({});
      recorder.record(craft, i);
    }
    const tape = recorder.snapshot()!;
    expect(tape.samples).toHaveLength(96);
    expect(tape.samples.at(-1)?.[0]).toEqual(Math.round(craft.pos.y));
    expect(readRescueLog({ tape }, false).tape).toEqual(tape);
    expect(readRescueLog({ tape: { ...tape, samples: [['<svg>']] } }, true).tape).toBeUndefined();
  }, 30_000); // 3,000 real physics ticks, including slow shared CI workers.
});

it('preserves signed seat spikes between readings and at stop without leaking them across worlds', () => {
  const { craft } = start();
  const f = flightOf(craft);
  const reel = new FlightTape();
  for (let tick = 1; tick <= 61; tick++) {
    f.pilotG = tick === 6 ? -4.1479 : tick === 8 ? 3.8 : tick === 61 ? 6.62 : 1;
    reel.record(craft, tick);
  }
  const stopped = reel.snapshot(true);
  expect(stopped?.samples.map(row => row[2])).toEqual([-41, 10, 66]);
  expect(readRescueLog(JSON.parse(JSON.stringify({ tape: stopped })), false).tape).toEqual(stopped);
  f.world = 'twin_mirrors';
  f.pilotG = 0.85;
  reel.record(craft, 62);
  expect(reel.snapshot(true)?.samples.map(row => row[2])).toEqual([9]);
});

it('keeps the next seat impulse, depleted charge and exposure on every airborne retry', () => {
  const { craft } = start();
  const next = start();
  const f = flightOf(craft);
  restoreCondition(craft, player);
  f.pilotG = 21;
  f.seatShockG = 8;
  const phys = craft._physiology;
  expect(mayRetry([craft])).toBe(true);
  retainCrew(craft, next.craft);
  expect(flightOf(next.craft)).toMatchObject({ pilotG: 21, seatShockG: 8 });
  expect(next.craft._physiology).toBe(phys);
  expect(condition(next.craft)).toEqual(player);
  next.craft.aero.glocActive = true;
  expect(mayRetry([craft, next.craft])).toBe(false);
});

it('restores rapport and heat only from a validated crew checkpoint', () => {
  const chart = { discoveries: [], qualifications: [...QUALIFICATIONS] };
  const memory = { liftShared: true, traded: false, saluted: false, strain: 0.73 };
  const rescue = stamps('rescue');
  rescue[6].crewMemory = memory;
  const resume = () => launchRescue(chart, {rescue: rescue.slice(0, 7), reverse: []}, 'rescue')!;
  const c = resume();
  expect(c.matchedSeconds).toBe(5);
  expect(c.crewMemory).toEqual(memory);
  c.crewMemory!.strain = 1;
  expect(resume().crewMemory?.strain).toBe(0.73);
  rescue[12].crewMemory = { ...memory, traded: true, saluted: true };
  expect(launchRescue(chart, {rescue, reverse: []}, 'reverse')?.crewMemory)
    .toEqual({ ...rescue[12].crewMemory, strain: 0 });
  for (const strain of [Infinity, -1, 1.01, NaN]) {
    rescue[6].crewMemory = { ...memory, strain };
    expect(resume().journey?.stamps).toHaveLength(6);
  }
});

it('keeps a pinned glide independent of campaign saves and rejects broken energy rows', () => {
  const { craft } = start();
  const c = flightOf(craft).chorus!;
  c.glide.exercise = 'crosswind';
  c.tape.record(craft, 30);
  Object.assign(c.glide, { receipt: 'LAST', horizontalWind: 410.4, wind: 410.8, drag: -158.7 });
  c.tape.record(craft, 60);
  const stopped = c.tape.snapshot(true)!;
  expect(stopped.samples[1].slice(10)).toEqual([410, 0, -159, 252, 2]);
  const rescue = stamps('rescue');
  const raw = { rescue, pinnedGlide: stopped };
  const saved = readRescueLog(JSON.parse(JSON.stringify(raw)), true);
  expect(saved.pinnedGlide).toEqual(stopped);
  expect(saved.rescue).toEqual(rescue);
  expect(readRescueLog(raw, false).pinnedGlide).toEqual(stopped);
  const sample = stopped.samples[1];
  for (const broken of [sample.slice(0, 12), [...sample.slice(0, 14), 5],
    [...sample.slice(0, 13), 500, 1], [...sample.slice(0, 14), Infinity], new Array(15)]) {
    const result = readRescueLog({ rescue, pinnedGlide: { ...stopped, samples: [sample, broken] } }, true);
    expect(result.pinnedGlide).toBeUndefined();
    expect(result.rescue).toEqual(rescue);
  }
  flightOf(craft).world = 'twin_mirrors';
  c.tape.record(craft, 61);
  expect(c.tape.snapshot(true)?.samples[0]).toHaveLength(10);
});

it('times a stop one physics tick after sampling, including across ring wrap and reload', () => {
  const { craft } = start();
  const tape = new FlightTape();
  for (let tick = 1; tick <= 1141; tick++) tape.record(craft, tick);
  const stopped = tape.snapshot(true)!;
  expect(stopped.samples).toHaveLength(39);
  expect(sampleTick(stopped)).toBe(1111);
  expect(sampleTick(stopped, 37)).toBe(1110);
  expect(sampleTick(tape.snapshot()!)).toBe(1110);
  const read = (tailTicks: unknown) =>
    readRescueLog(JSON.parse(JSON.stringify({ tape: { ...stopped, tailTicks } })), false).tape!;
  expect(read(1)).toEqual(stopped);
  for (const invalid of [undefined, -1, 0, 30, 0.5, '1', null]) {
    expect(sampleTick(read(invalid))).toBe(1140);
  }
  for (let tick = 1142; tick <= 3029; tick++) tape.record(craft, tick);
  const wrapped = tape.snapshot(true)!;
  expect(wrapped.samples).toHaveLength(96);
  expect(sampleTick(wrapped)).toBe(94 * 30 + 29);
  tape.record(craft, 3030);
  expect(sampleTick(tape.snapshot(true)!)).toBe(95 * 30);
  expect(tape.snapshot(true)?.tailTicks).toBeUndefined();
});

it('keeps the failing tick of an interrupted hold even if the crew rematches before the next sample', () => {
  const { craft } = start();
  const flight = flightOf(craft);
  flight.world = 'roche_slingshot';
  const c = flight.chorus!;
  c.range = 52;
  c.relativeSpeed = 0.1;
  for (let i = 1; i <= 90; i++) {
    // A sideways slip with zero radial closure breaks the hold for one tick.
    c.matchedSeconds = (i < 37 ? 480 + i : i - 37) / 120;
    c.relativeSpeed = i === 37 ? 3.01 : 0.1;
    c.tape.record(craft, i);
  }
  const tape = c.tape.snapshot()!;
  expect(tape.samples.map(row => row.slice(10))).toEqual([
    [10, 510, 0, 0], [10, 23, 516, 2], [10, 53, 0, 0],
  ]);
  const rescue = stamps('rescue').slice(0, 4);
  const attempt = { direction: 'rescue', index: 4, tape };
  const loaded = readRescueLog(JSON.parse(JSON.stringify({ rescue, attempt })), true);
  expect(loaded).toEqual({ rescue, reverse: [], attempt });
  expect(loaded.attempt?.tape.samples[1]).not.toBe(tape.samples[1]);
  const invalid = [
    { direction: 'reverse' }, { index: 0 }, { index: 5 }, { index: { toString: 1 } },
    { tape: { ...tape, samples: tape.samples.slice(0, 1) } },
    ...[[10, 601, 0, 0], [10, 0, 600, 2], [10, 0, 3, 10], [10, 0, 3]].map(end =>
      ({ tape: { ...tape, samples: tape.samples.map(row => [...row.slice(0, 10), ...end]) } })),
  ];
  for (const bad of invalid) {
    expect(readRescueLog({ rescue, attempt: { ...attempt, ...bad } }, true)).toEqual({ rescue, reverse: [] });
  }
  expect(readRescueLog({ rescue, attempt }, false)).toEqual({ rescue: [], reverse: [] });
  const school = { direction: 'practice', index: 2, tape };
  expect(readRescueLog({ attempt: school }, false)).toEqual({ rescue: [], reverse: [], attempt: school });
});

it('anchors a stop before the first quarter-second to the actual observations', () => {
  const { craft } = start();
  const tape = new FlightTape();
  tape.record(craft, 16);
  expect(tape.snapshot(true)?.samples).toHaveLength(1);
  craft.pos.y++;
  tape.record(craft, 17);
  const short = tape.snapshot(true)!;
  expect(short.samples[1][0] - short.samples[0][0]).toBe(1);
  expect(sampleTick(short)).toBe(1);
  tape.record(craft, 30);
  expect(tape.snapshot(true)?.samples).toHaveLength(1);
});
