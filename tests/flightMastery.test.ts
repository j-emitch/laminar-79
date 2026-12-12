import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import {
  FLIGHT_WORLDS, adjacentWorld, carryFlight, createFlight, discoverWorld,
  flightOf, nextQualification, qualifyFlight, readFlightChart, supportRating,
  type FlightState,
} from '../src/sim/flightMastery';

describe('Cross-world flight contract', () => {
  it('connects every playable environment in a reversible circuit independent of qualifications', () => {
    expect([...FLIGHT_WORLDS].sort()).toEqual(ENCOUNTERS.map(enc => enc.id).sort());
    expect(adjacentWorld('calibration', 1)).toBe('twin_mirrors');
    expect(adjacentWorld('twin_mirrors', 1)).toBe('roche_slingshot');
    expect(adjacentWorld('calibration', -1)).toBe('free_flight');
    for (const world of FLIGHT_WORLDS) {
      expect(adjacentWorld(adjacentWorld(world, 1), -1)).toBe(world);
    }
  });

  it('keeps chart discoveries independent and prevents repeat or out-of-order qualifications', () => {
    const chart = readFlightChart(undefined);
    expect(supportRating(chart)).toBe(7.5);
    expect(qualifyFlight(chart, 'binary')).toBe(false);
    for (const world of FLIGHT_WORLDS) {
      expect(discoverWorld(chart, world)).toBe(true);
      expect(discoverWorld(chart, world)).toBe(false);
    }
    expect(supportRating(chart)).toBe(7.5);
    for (const [line, rating] of [['ridge', 9], ['breach', 12], ['binary', 15]] as const) {
      expect(nextQualification(chart)).toBe(line);
      expect(qualifyFlight(chart, line)).toBe(true);
      expect(qualifyFlight(chart, line)).toBe(false);
      expect(supportRating(chart)).toBe(rating);
    }
    expect(nextQualification(chart)).toBeNull();
    expect(readFlightChart(JSON.parse(JSON.stringify(chart)))).toEqual(chart);
  });

  it('treats legacy and corrupt data as unearned and keeps only valid ordered progress', () => {
    for (const old of [null, false, [], '15', { rating: 15 }, { qualifications: ['binary'] }]) {
      expect(supportRating(readFlightChart(old))).toBe(7.5);
    }
    const chart = readFlightChart({
      discoveries: ['twin_mirrors', 'bogus', 'twin_mirrors', 5, 'free_flight'],
      qualifications: ['ridge', 'binary', 'breach'],
    });
    expect(chart.discoveries).toEqual(['twin_mirrors', 'free_flight']);
    expect(supportRating(chart)).toBe(9);
  });

  it('isolates craft and carries the earned rating and spent reserve through a region change', () => {
    const a: { flight?: FlightState } = {};
    const b: { flight?: FlightState } = {};
    const from = flightOf(a);
    expect(flightOf(a)).toBe(from);
    from.reserve = 0.16;
    from.medium = 'submerged';
    from.depthM = 13;
    from.carve = 'loaded';
    from.expedition = true;
    qualifyFlight(from.chart, 'ridge');
    discoverWorld(from.chart, 'calibration');
    const to = carryFlight(from, 'twin_mirrors');
    expect(to.world).toBe('twin_mirrors');
    expect(to.expedition).toBe(true);
    expect(to.reserve).toBe(0.16);
    expect(to.medium).toBe('air');
    expect(to.depthM).toBe(0);
    expect(to.carve).toBe('ready');
    expect(supportRating(to.chart)).toBe(9);
    discoverWorld(to.chart, 'twin_mirrors');
    expect(from.chart.discoveries).toEqual(['calibration']);
    expect(flightOf(b)).toEqual(createFlight());
  });
});
