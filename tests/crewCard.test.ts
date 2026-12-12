import { expect, it } from 'vitest';
import { crewCard } from '../src/campaign/crewCard';
import { Journey } from '../src/campaign/rescue';
import { ChorusFlight } from '../src/sim/chorus';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';

it('uses the arrival world and actual pitch mode even after a continuous crossing', () => {
  const c = new ChorusFlight('rescue', 'calibration');
  const wet = crewCard('twin_mirrors', c, 'stardust', true);
  expect(wet.title).toContain('PELAGIA');
  expect(wet.rows.map(r => r[0])).toEqual(['SHIFT + S', 'TOW  /  14 m', 'W  /  VENT', 'N + SPACE', '000°  /  NORTH', 'Y  /  RETRY']);
  const orbit = crewCard('roche_slingshot', c, 'stardust', false);
  expect(orbit.rows[1][0]).toContain('S / W');
  expect(orbit.rows[3][0]).toBe('5 SECONDS');
  c.joined = true;
  const home = crewCard('calibration', c, 'stardust', false);
  expect(home.rows.map(r => r[0])).toEqual(['A · D · A', 'SALUTE', 'Y  /  RETRY']);
});

it('keeps practice local, with a separate cue for the solo climb', () => {
  for (const world of FLIGHT_WORLDS) {
    const c = new ChorusFlight('practice', world);
    const card = crewCard(world, c, 'sol_drifter', false);
    expect(card.rows.at(-1)?.[1]).toContain('checkpoint');
    expect(card.rows.flat().join(' ')).not.toContain('Dip to cross');
  }
  const c = new ChorusFlight('practice', 'grand_harmonic');
  c.glide.exercise = 'column';
  expect(crewCard(c.start, c, 'sol_drifter', false).rows[1][0]).toBe('SUN COLUMN');
});

it('directs a reverse crew south, keeps Velvet in the lead and calls for a clean coast', () => {
  const c = new ChorusFlight('reverse', 'calibration');
  c.joined = true;
  c.journey = new Journey('reverse', []);
  const tips = (w: typeof c.start) => crewCard(w, c, 'sol_drifter', false).rows.flat().join(' ');
  expect(tips('calibration')).toContain('180°');
  expect(tips('grand_harmonic')).toContain('Trail Velvet');
  expect(tips('grand_harmonic')).toContain('SHARED');
  expect(tips('velvet_shear')).not.toContain('Let Velvet through');
  expect(tips('roche_slingshot')).toContain('release Space');
});

it('matches Sun Column control direction and pressure to the flown craft', () => {
  const c = new ChorusFlight('practice', 'grand_harmonic');
  c.glide.exercise = 'column';
  const sol = crewCard(c.start, c, 'sol_drifter', true);
  expect(sol.rows[2][0]).toMatch(/^S +\/ +PUSH/);
  expect(sol.rows[2][1]).toContain('0.67 s');
  const disc = crewCard(c.start, c, 'velvet_saucer', false);
  expect(disc.rows[2][0]).toMatch(/^S +\/ +PULL/);
  expect(disc.rows[2][1]).toContain('0.48 s');
  expect(disc.rows[3][0]).toMatch(/^S +\/ +PULL/);
  expect(disc.rows[3][1]).toContain('1.21 s');
  expect(disc.rows.flat().join(' ')).not.toContain('PUSH');
  const fast = crewCard(c.start, c, 'stardust', true);
  expect(fast.rows[2][0]).toMatch(/^W +\/ +PULL/);
  expect(fast.rows[3][0]).toMatch(/^S +\/ +PUSH/);
  expect(fast.rows[3][1]).toContain('live timing (≈0.17 s)');
  expect(fast.rows[4][1]).toContain('4 m/s');
});

it('offers the SAS timing switch only for a Sol glide', () => {
  const c = new ChorusFlight('practice', 'calibration');
  const direct = 'In DIRECT, tap H for SAS timing.';
  expect(crewCard(c.start, c, 'sol_drifter', false).rows[0][1]).toContain(direct);
  expect(crewCard(c.start, c, 'velvet_saucer', true).rows[0][1]).not.toContain(direct);
  expect(crewCard('twin_mirrors', c, 'sol_drifter', false).rows[0][1]).not.toContain(direct);
});

it('separates the heavy rolling pull from the light-jet and Sol cards', () => {
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  for (const jet of ['east', 'west', 'light'] as const) {
    c.glide.jet = jet;
    const rows = crewCard(c.start, c, 'stardust', true).rows;
    expect(rows.length).toBeLessThanOrEqual(6);
    const card = rows.flat().join(' ');
    expect(card.includes('90°  /  [7] + W')).toBe(jet !== 'light');
    expect(card.includes('When +G clears')).toBe(jet !== 'light');
    expect(card.includes('Open on [4] + W')).toBe(jet !== 'light');
    expect(card.includes('live mark (≈249°)')).toBe(jet !== 'light');
    const normal = crewCard(c.start, c, 'stardust', false).rows.flat().join(' ');
    expect(normal.includes('90°  /  [7] + S')).toBe(jet !== 'light');
    expect(crewCard(c.start, c, 'sol_drifter', false).rows.flat().join(' ')).not.toContain('249°');
  }
});

it('offers a measured opening only on the Stardust practice wave', () => {
  const c = new ChorusFlight('practice', 'calibration');
  expect(crewCard(c.start, c, 'stardust', true).rows[1][0]).toBe('[4] + W');
  expect(crewCard(c.start, c, 'stardust', false).rows[2][1]).toContain('by hand');
  const rescue = new ChorusFlight('rescue', 'calibration');
  expect(crewCard(c.start, rescue, 'stardust', false).rows.flat().join(' ')).not.toContain('[4]');
});

it('gives both Crosswind pilots the return window and energy margin', () => {
  const c = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  for (const tier of ['sol_drifter', 'stardust'] as const) {
    const words = crewCard(c.start, c, tier, false).rows.flat().join(' ');
    for (const cue of ['0.2 s', '2.5 m', 'TRK & HDG <4°', '>45 J/kg']) expect(words).toContain(cue);
  }
});

it('keeps the second wake catch in practice and the southbound throttle schedule in the expedition', () => {
  const hints = (mode: 'practice' | 'rescue' | 'reverse') => {
    const c = new ChorusFlight(mode, 'grand_harmonic');
    const card = crewCard(c.start, c, 'sol_drifter', false);
    expect(card.rows.length).toBeLessThanOrEqual(6);
    return card.rows.flat().join(' ');
  };
  expect(hints('practice')).toMatch(/CARRY.*2.5 s/);
  expect(hints('reverse')).toMatch(/DUST.*18%.*50%/);
  expect(hints('rescue')).not.toMatch(/CARRY|18%/);
});
