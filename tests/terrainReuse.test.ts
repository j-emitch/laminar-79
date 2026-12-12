import { expect, it, vi } from 'vitest';
import { region } from '../src/campaign/expedition';
import { waveContact } from '../src/sim/depths';
import { FLIGHT_WORLDS } from '../src/sim/flightMastery';
import { FlowField } from '../src/sim/flowField';
import { vec3 } from '../src/sim/math';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { TerrainField } from '../src/sim/terrain';

it.each(FLIGHT_WORLDS)('keeps the full terrain sample and lookout clearance in %s', world => {
  const field = new RegionTerrain(region(world).terrainConfig);
  for (const extended of [false, true]) {
    field.extended = extended;
    for (const pos of [vec3(0, 45, 220), vec3(350, 45, 790), vec3(-870, 70), vec3(1830, 200, -820)]) {
      const expected = TerrainField.prototype.sample.call(field, pos, 18);
      field.sample(pos, 9);
      expect(field.sample(pos, 18)).toEqual(expected);
      expect(field.clearanceAt(pos.x, pos.y, pos.z)).toBe(expected.agl);
    }
  }
});

it('reuses exact positions for both hulls and leaves waves, mutable vectors and span independent', () => {
  const field = new RegionTerrain(region('twin_mirrors').terrainConfig);
  const pos = vec3(350, 44, 790);
  const other = vec3(366, 45, 800);
  const expected = TerrainField.prototype.sample.call(field, pos, 20);
  const first = field.sample(pos, 8);
  expect(first.groundEffectFactor).not.toBe(expected.groundEffectFactor);
  expect(waveContact(field, pos, first, 2)).toBeDefined();
  first.normal.x = 42;
  first.biomeMix!.ocean = 99;
  field.sample(other);
  const heights = vi.spyOn(field, 'heightAt');
  expect(field.sample({ ...pos }, 20)).toEqual(expected);
  field.sample(other);
  expect(heights).not.toHaveBeenCalled();
  pos.x += 1e-8;
  field.sample(pos);
  expect(heights).toHaveBeenCalled();
});

it('invalidates samples after configuration edits, changes of shelf and a regional handoff', () => {
  const field = new RegionTerrain(region('calibration').terrainConfig);
  const pos = vec3(1980, 80, 80);
  const check = () => expect(field.sample(pos)).toEqual(TerrainField.prototype.sample.call(field, pos));
  check();
  field.extended = true;
  check();
  field.config.seed++;
  check();
  field.config.waterLevel = 500;
  check();
  field.reset(region('grand_harmonic').terrainConfig);
  check();
});

it('retains wake induction on both sides of a grid boundary and independent ring centres', () => {
  for (const cell of [-513, -512, -1, 0, 511, 512]) {
    const field = new FlowField();
    const x = cell * 70;
    for (const side of [-1, 1]) {
      field.emitVortexSegment('lead', vec3(x + 4 * side, 20, -12), vec3(x + 4 * side, 20, 12), side * 60);
    }
    expect(field.sample(vec3(x, 20), 0, 'trail').foreignWake!.y).toBeLessThan(-3);
    for (const segment of field.segments) segment.age = 5.5;
    field.step(1 / 120, 5.51);
    field.step(1 / 120, 5.52);
    expect(field.segments.map(segment => segment.ringCenter)).toEqual([vec3(x - 4, 20), vec3(x + 4, 20)]);
  }
});
