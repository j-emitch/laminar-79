import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultDossier, hydrateChart, loadDossier, saveChartChanges, saveDossier,
} from '../src/ai/dossier';
import { carryFlight, discoverWorld, qualifyFlight, supportRating, type FlightState } from '../src/sim/flightMastery';

const key = 'laminar79_player_dossier_v1';
let raw: string | null;
const setItem = vi.fn((_key: string, value: string) => { raw = value; });

describe('v1 flight chart', () => {
  beforeEach(() => {
    raw = null;
    setItem.mockClear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => k === key ? raw : null, setItem });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('keeps old purchases and campaign progress independent from qualifications', () => {
    raw = JSON.stringify({
      xp: 380, credits: 10, completedEncounters: ['calibration'], upgrades: { harmonicCapacitor: true },
      selectedTier: 'velvet_saucer', unlockedTiers: ['sol_drifter', 'velvet_saucer'],
    });
    const dossier = loadDossier();
    expect(dossier).toMatchObject({ xp: 380, credits: 10, selectedTier: 'velvet_saucer',
      completedEncounters: ['calibration'], upgrades: { harmonicCapacitor: true, governorStripped: false } });
    expect(supportRating(dossier.chart)).toBe(7.5);
    saveDossier(dossier);
    expect(setItem).toHaveBeenCalledWith(key, expect.any(String));
    expect(loadDossier()).toEqual(dossier);
  });

  it('restores only owned craft when an old lab preview was saved', () => {
    raw = JSON.stringify({
      selectedTier: 'stardust', unlockedTiers: ['velvet_saucer'],
      chart: { qualifications: ['ridge', 'breach'] }, credits: 399,
    });
    expect(loadDossier()).toMatchObject({
      selectedTier: 'sol_drifter', unlockedTiers: ['sol_drifter', 'velvet_saucer'],
      chart: { qualifications: ['ridge', 'breach'] }, credits: 399,
    });
  });

  it('rejects bad craft, malformed counts, unknown discoveries and out-of-order awards', () => {
    raw = '{';
    expect(loadDossier()).toEqual(createDefaultDossier());
    raw = JSON.stringify({
      selectedTier: 'missing', unlockedTiers: [null], upgrades: { governorStripped: 'true' },
      credits: -5, xp: '900', readabilityPct: '<img>', breakLeftCount: null,
      chart: { rating: 15, discoveries: ['free_flight', 'free_flight', false],
        qualifications: ['ridge', 'binary', 'breach'], pending: 'binary' },
    });
    expect(loadDossier()).toEqual({ ...createDefaultDossier(),
      chart: { discoveries: ['free_flight'], qualifications: ['ridge'] } });
  });

  it('saves only changes, including discoveries after travel, even if the old chart later changes', () => {
    const dossier = loadDossier();
    const player: { flight?: FlightState } = {};
    const home = hydrateChart(player, 'calibration', dossier);
    saveChartChanges(player, dossier);
    expect(setItem).not.toHaveBeenCalled();
    qualifyFlight(home.chart, 'ridge');
    saveChartChanges(player, dossier);
    const away = player.flight = carryFlight(home, 'twin_mirrors');
    discoverWorld(away.chart, 'twin_mirrors');
    discoverWorld(home.chart, 'grand_harmonic');
    saveChartChanges(player, dossier);
    qualifyFlight(away.chart, 'breach');
    saveChartChanges(player, dossier);
    saveChartChanges(player, dossier);
    expect(setItem).toHaveBeenCalledTimes(3);
    const restored = hydrateChart({}, 'roche_slingshot', loadDossier());
    expect(restored.chart).toEqual({ discoveries: ['twin_mirrors'], qualifications: ['ridge', 'breach'] });
    expect(restored.world).toBe('roche_slingshot');
    expect(restored.chart).not.toBe(away.chart);
    expect(raw).not.toContain('reserve');
  });
});
