import { expect, it } from 'vitest';
import { chorusBoard } from '../src/campaign/chorusBoard';
import type { Recording, Sample, Tape } from '../src/campaign/rescueLog';
import { QUALIFICATIONS } from '../src/sim/flightMastery';

const chart = { discoveries: [], qualifications: [...QUALIFICATIONS] };
const samples: Sample[] = [
  [220, 74, 13, 100, 18, 60, 8, -2, 0, -60],
  [222, 75, 10, 100, 18, 44, 0, 0, -15, 0],
  [221, 75, 11, 100, 18, 45, -4, 2, 20, 60],
];
function render(tape?: Tape, recording?: Recording) {
  return chorusBoard(chart, { rescue: [], reverse: [], tape, archive: recording && [recording] });
}

it('plots signed wake and roll around the same zero line while retaining the support readout', () => {
  const board = render({ world: 'grand_harmonic', samples });
  expect(board).toContain('Wake -2…+2 W/kg');
  expect(board).toContain('Roll -60…+60 %');
  expect(board.match(/points="0,96 50,50 100,4"/g)).toHaveLength(2);
  expect(board).toContain('100% reserve');
  expect(board).toContain('Seat load + Reserve');
});

it('uses closing speed and range for an intercept, then pitch and altitude over the lagoon', () => {
  const orbit = render(undefined, { direction: 'rescue', index: 4, finish: { world: 'roche_slingshot', samples } });
  expect(orbit).toContain('Range 40…60 m');
  expect(orbit).toContain('Closing -8…+8 m/s');
  const lagoon = render(undefined, { direction: 'reverse', index: 10, finish: { world: 'twin_mirrors', samples } });
  expect(lagoon).toContain('Altitude 220…230 m');
  expect(lagoon).toContain('Pitch -20…+20 %');
});

it('keeps single-sample archives legible with no fake contact controls on a solo approach', () => {
  const board = render({ world: 'calibration', samples: [[230, 68, 10, 100, 0, -1, 0, 0, 0, 0]] });
  expect(board).not.toMatch(/NaN|Infinity|Range \+ Closing/);
  expect(board).toContain('Altitude 230…240 m');
  expect(board).toContain('Speed 65…75 m/s');
});

it('exposes the six stock lessons and distinct specialist controls before qualification', () => {
  const board = chorusBoard({ discoveries: [], qualifications: [] }, { rescue: [], reverse: [] });
  expect(board).not.toContain('data-rescue=');
  expect(board).toContain('data-jet');
  expect(board).toContain('data-short-throw');
  expect(board).toContain('Measured strokes');
  expect(board).toContain('hold O and that number together');
  for (const wind of ['west', 'east', 'light']) expect(board).toContain('option value="' + wind + '"');
  expect(board.match(/data-practice="/g)).toHaveLength(6);
  expect(board.match(/aria-describedby="brief-/g)).toHaveLength(13);
  for (const key of ['data-ridge', 'data-column', 'data-crosswind', 'data-lyra', 'data-surf="crest"', 'data-surf="trough"', 'data-surf="channel"']) {
    expect(board.split(key)).toHaveLength(2);
  }
});

it('defaults a solo Sun Column replay to altitude and speed', () => {
  const board = render({ world: 'grand_harmonic', samples: [[230, 68, 10, 100, 0, -1, 0, 0, 0, 0]] });
  expect(board).toContain('Altitude 230…240 m');
  expect(board).toContain('Speed 65…75 m/s');
  expect(board).not.toContain('Wake + Roll');
});

it('plots horizontal versus net work and retains signed losses on the Crosswind tape', () => {
  const take: Tape = { world: 'calibration', samples: [
    [232, 68, 10, 100, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    [230, 75, 13, 100, 0, -1, 0, 0, 0, 0, 710, -20, -151, 539, 3],
  ] };
  const html = chorusBoard(chart, { rescue: [], reverse: [], pinnedGlide: take });
  expect(html).toContain('Pinned · Crosswind');
  expect(html).toContain('Horizontal -710…+710 J/kg');
  expect(html).toContain('Net -710…+710 J/kg');
  expect(html).toContain('points="0,50 100,4"');
  expect(html).toContain('points="0,50 100,' + (96 - 92 * (539 + 710) / 1420) + '"');
  expect(html).toContain('Vertical + Drag');
  expect(html).toContain('Return +539 J/kg · H+710 V-20 D-151 J/kg');
  expect(html).not.toContain('data-pin-glide');
  expect(render({ world: 'calibration', samples })).not.toContain('Vertical + Drag');
});

it('compares like attempts at their real stops with shared scales and signed changes', () => {
  const tape: Tape = { world: 'roche_slingshot', samples: [
    [1550, 80, 10, 100, 58, 50, 0, 0, 0, 0, 10, 559, 0, 0],
    [1550, 95, 8, 100, 58, 20, -15, 0, 0, 0, 1501, 0, 579, 2],
  ], tailTicks: 5 };
  const reference = { direction: 'rescue' as const, index: 4, tape };
  const finish: Tape = { world: tape.world, samples: [
    [1550, 72, 10, 100, 58, 52, 0, 0, 0, 0, 31, 570, 0, 0],
    [1550, 72, 10, 100, 58, 52, 0, 0, 0, 0, 2, 600, 0, 0],
  ] };
  function take(attempt = reference) {
    return chorusBoard(chart, { rescue: [], reverse: [], attempt, archive: [
      { direction: 'rescue', index: 4, finish },
    ] });
  }
  expect(take()).toContain('Range 20…55 m');
  expect(take()).toContain('Closing -15…+15 m/s');
  expect(take()).toContain('Range 20 → 52 m (+32)');
  expect(take()).toContain('Closing -15 → 0 m/s (+15)');
  expect(take()).toContain('Δv 15.01 → 0.02 m/s');
  expect(take()).toContain('Align first samples');
  expect(take()).toContain('Held 5.00 / 5 s');
  expect(take()).not.toMatch(/NaN|Infinity/);
  expect(take({ ...reference, index: 5 })).not.toContain('data-align');
  const miss = chorusBoard(chart, { rescue: [], reverse: [], attempt: reference });
  expect(miss).toContain('Lost 4.83 s hold');
  expect(miss).toContain('Δv over 3 m/s');
  expect(miss).toContain('Gap opening');
  const legacy = render({ world: tape.world, samples });
  expect(legacy).not.toMatch(/Δv |Held [0-9]|data-align/);
});
