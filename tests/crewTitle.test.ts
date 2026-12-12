import { expect, it } from 'vitest';
import { Journey } from '../src/campaign/rescue';
import { FINISH, leg, type Direction, type Stamp } from '../src/campaign/rescueLog';
import { crewTitle } from '../src/hud/crewTitle';
import { ChorusFlight } from '../src/sim/chorus';

it('labels the actual lesson instead of the frozen solo chart', () => {
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  c.glide.jet = 'west';
  expect(crewTitle(c, c.start, '')).toEqual({
    title: 'PRACTICE • CROSSWIND · WEST', detail: 'F1 CHECKLIST • Y RETRY',
  });
  expect(crewTitle(c, 'twin_mirrors', '').title).toContain('FREE FLIGHT');
  const surf = new ChorusFlight('practice', 'twin_mirrors');
  surf.surf = 'trough';
  expect(crewTitle(surf, surf.start, '').title).toContain('SURF · TROUGH');
});

it.each<Direction>(['rescue', 'reverse'])('follows the active %s log including each crossing', mode => {
  const c = new ChorusFlight(mode, 'calibration');
  const stamps: Stamp[] = [];
  c.journey = new Journey(mode, stamps);
  for (let i = 0; i < FINISH; i++) {
    const here = leg(mode, i);
    const plate = crewTitle(c, here.world, '');
    expect(plate.title.startsWith(mode.toUpperCase() + ' • TO ')).toBe(here.crossing);
    expect(plate.detail).toBe(i + '/13 EARNED');
    expect(plate.title).not.toContain('HOME');
    if (i === 1) {
      const contrary = mode === 'reverse' ? '→ PELAGIA 90%' : '→ GAIA 90%';
      const actual = crewTitle(c, here.world, contrary);
      expect(actual.title).toContain(mode === 'reverse' ? 'TO GAIA' : 'TO PELAGIA');
      expect(actual.detail).toBe('1/13 • ' + contrary);
    }
    stamps.push({mark: here.mark, player: {support: 1, harmony: 100, charge: 1, hot: false}});
  }
  const done = crewTitle(c, 'calibration', '');
  expect(done.detail).toBe('13/13 EARNED');
  expect(done.title).toContain(mode === 'reverse' ? 'BOTH WAYS HOME' : 'CHORUS HOME');
});
