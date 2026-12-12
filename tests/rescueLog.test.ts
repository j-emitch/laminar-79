import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier, loadDossier, saveDossier } from '../src/ai/dossier';
import { condition, mayRetry, retainCrew, FINISH, FlightTape, leg, readRescueLog, restoreCondition, type Direction, type Stamp } from '../src/campaign/rescueLog';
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
      route: current.maneuver === 'divide' && !current.crossing ? 'pass' : undefined,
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
