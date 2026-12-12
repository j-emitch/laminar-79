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
