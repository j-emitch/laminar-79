import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultDossier,
  loadDossier,
  recordParkourBestMs,
  recordPoiSpotted,
  recordSecretDiscovered,
  saveDossier,
  type FieldAtlasSave,
} from '../src/ai/dossier';
import { qualifyFlight } from '../src/sim/flightMastery';

const STORAGE_KEY = 'laminar79_player_dossier_v1';
let raw: string | null = null;
const setItem = vi.fn((key: string, value: string) => {
  if (key === STORAGE_KEY) raw = value;
});

describe('Field Atlas & Parkour PB v1 save compatibility', () => {
  beforeEach(() => {
    raw = null;
    setItem.mockClear();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k === STORAGE_KEY ? raw : null),
      setItem,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps default dossier and legacy v1 saves free of atlas/parkour keys while preserving exact chart', () => {
    const def = createDefaultDossier();
    expect(def.atlas).toBeUndefined();
    expect(def.parkourBestMs).toBeUndefined();
    expect('atlas' in def).toBe(false);
    expect('parkourBestMs' in def).toBe(false);

    raw = JSON.stringify({
      xp: 120,
      credits: 450,
      chart: { discoveries: ['calibration'], qualifications: ['ridge'] },
    });
    const loaded = loadDossier();
    expect(loaded.atlas).toBeUndefined();
    expect(loaded.parkourBestMs).toBeUndefined();
    expect(loaded.chart).toEqual({ discoveries: ['calibration'], qualifications: ['ridge'] });
  });

  it('round-trips valid FieldAtlasSave and parkourBestMs without touching FlightChart or STORAGE_KEY', () => {
    const base = createDefaultDossier();
    qualifyFlight(base.chart, 'ridge');
    base.chart.discoveries.push('twin_mirrors');
    const chartSnapshot = structuredClone(base.chart);

    const atlas: FieldAtlasSave = {
      secrets: ['aurelia:arch_01', 'orion-shard_2'],
      spottedPois: ['poi_ridge_spire', 'poi:salt-flat'],
      scannedCount: 7,
    };
    const withAtlas = recordPoiSpotted(
      recordSecretDiscovered({ ...base, atlas: { secrets: [], spottedPois: [], scannedCount: 7 } }, atlas.secrets[0]),
      atlas.spottedPois[0],
    );
    const updated = recordParkourBestMs(
      recordPoiSpotted(recordSecretDiscovered(withAtlas, atlas.secrets[1]), atlas.spottedPois[1]),
      'aurelia:ridge_line-1',
      18432.5,
    );

    expect(updated.chart).toBe(base.chart);
    expect(updated.chart).toEqual(chartSnapshot);
    expect(base.atlas).toBeUndefined();
    expect(base.parkourBestMs).toBeUndefined();

    saveDossier(updated);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledWith(STORAGE_KEY, expect.any(String));
    expect(raw).not.toContain('reserve');

    const reloaded = loadDossier();
    expect(reloaded).toEqual(updated);
    expect(reloaded.chart).toEqual(chartSnapshot);
  });

  it('rejects prototype pollution, invalid IDs, non-finite/non-positive PBs, and bad scannedCount', () => {
    raw =
      '{"chart":{"discoveries":["free_flight"],"qualifications":["ridge"]},' +
      '"atlas":{"secrets":["__proto__","constructor","prototype","BAD_UPPER","has space","' +
      'a'.repeat(65) +
      '",123,null,"valid_secret:1","valid_secret:1"],' +
      '"spottedPois":["__proto__","constructor","prototype","poi!","ok-poi_2","ok-poi_2"],' +
      '"scannedCount":-4},' +
      '"parkourBestMs":{"__proto__":111,"constructor":222,"prototype":333,' +
      '"zero_ms":0,"neg_ms":-50,"str_ms":"900","null_ms":null,"BadCase":500,"' +
      'c'.repeat(65) +
      '":500,"good:course-1":4321.25}}';

    const loaded = loadDossier();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(loaded.parkourBestMs ?? {}, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(loaded.parkourBestMs ?? {}, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(loaded.parkourBestMs ?? {}, 'prototype')).toBe(false);

    expect(loaded.atlas).toEqual({
      secrets: ['valid_secret:1'],
      spottedPois: ['ok-poi_2'],
    });
    expect(loaded.parkourBestMs).toEqual({ 'good:course-1': 4321.25 });
    expect(loaded.chart).toEqual({ discoveries: ['free_flight'], qualifications: ['ridge'] });

    // Non-finite numbers and completely corrupted atlas/parkour containers collapse to undefined
    raw = JSON.stringify({
      atlas: {
        secrets: ['__proto__', 'constructor', 'prototype', 'INVALID!'],
        spottedPois: [false, {}],
        scannedCount: 3.5,
      },
      parkourBestMs: {
        inf_run: Infinity,
        nan_run: Number.NaN,
        neg_run: -10,
        zero_run: 0,
      },
    });
    const stripped = loadDossier();
    expect(stripped.atlas).toBeUndefined();
    expect(stripped.parkourBestMs).toBeUndefined();

    // Non-object / array payloads
    raw = JSON.stringify({ atlas: ['a'], parkourBestMs: 'corrupt' });
    const badContainers = loadDossier();
    expect(badContainers.atlas).toBeUndefined();
    expect(badContainers.parkourBestMs).toBeUndefined();

    // Inherited properties on parsed objects must not leak (tested via scannedCount: 0 valid preservation)
    raw = JSON.stringify({ atlas: { secrets: [], spottedPois: [], scannedCount: 0 } });
    expect(loadDossier().atlas).toEqual({ secrets: [], spottedPois: [], scannedCount: 0 });
  });

  it('deduplicates entries and enforces caps (64 secrets, 256 POIs, 64 parkour courses)', () => {
    const secrets = Array.from({ length: 80 }, (_, i) => `sec_${i}`);
    const dupSecrets = [...secrets.slice(0, 5), ...secrets];
    const spottedPois = Array.from({ length: 300 }, (_, i) => `poi_${i}`);
    const dupPois = [...spottedPois.slice(0, 10), ...spottedPois];
    const parkourBestMs: Record<string, number> = {};
    for (let i = 0; i < 80; i++) {
      parkourBestMs[`course_${i}`] = 1000 + i;
    }

    raw = JSON.stringify({
      atlas: { secrets: dupSecrets, spottedPois: dupPois, scannedCount: 12 },
      parkourBestMs,
    });
    const loaded = loadDossier();
    expect(loaded.atlas?.secrets).toHaveLength(64);
    expect(loaded.atlas?.secrets[0]).toBe('sec_0');
    expect(loaded.atlas?.secrets[63]).toBe('sec_63');
    expect(loaded.atlas?.spottedPois).toHaveLength(256);
    expect(loaded.atlas?.spottedPois[0]).toBe('poi_0');
    expect(loaded.atlas?.spottedPois[255]).toBe('poi_255');
    expect(loaded.atlas?.scannedCount).toBe(12);
    expect(Object.keys(loaded.parkourBestMs ?? {})).toHaveLength(64);

    // Pure helpers also enforce caps without mutating inputs
    const overSecret = recordSecretDiscovered(loaded, 'sec_99');
    expect(overSecret).toBe(loaded);
    const overPoi = recordPoiSpotted(loaded, 'poi_999');
    expect(overPoi).toBe(loaded);
    const overCourse = recordParkourBestMs(loaded, 'course_99', 500);
    expect(overCourse).toBe(loaded);
    // Improving an existing course at cap IS allowed
    const improvedAtCap = recordParkourBestMs(loaded, 'course_0', 999);
    expect(improvedAtCap.parkourBestMs?.course_0).toBe(999);
    expect(loaded.parkourBestMs?.course_0).toBe(1000);
  });

  it('enforces pure immutability, allowedIds filtering, and deduplication in recordSecretDiscovered/recordPoiSpotted', () => {
    const start = createDefaultDossier();
    const chartRef = start.chart;
    qualifyFlight(start.chart, 'ridge');
    const chartBefore = structuredClone(start.chart);

    const allowedSet = new Set(['aurelia_secret_1', 'orion_secret_2']);
    expect(recordSecretDiscovered(start, 'unlisted_secret', allowedSet)).toBe(start);
    expect(recordSecretDiscovered(start, '__proto__', allowedSet)).toBe(start);
    expect(recordSecretDiscovered(start, 'BAD_ID')).toBe(start);
    expect(recordSecretDiscovered(start, 'aurelia_secret_1', ['other_secret'])).toBe(start);

    const d1 = recordSecretDiscovered(start, 'aurelia_secret_1', allowedSet);
    expect(d1).not.toBe(start);
    expect(start.atlas).toBeUndefined();
    expect(d1.atlas).toEqual({ secrets: ['aurelia_secret_1'], spottedPois: [] });
    expect(d1.chart).toBe(chartRef);
    expect(d1.chart).toEqual(chartBefore);

    // Duplicate is a no-op returning same reference
    expect(recordSecretDiscovered(d1, 'aurelia_secret_1', allowedSet)).toBe(d1);

    // Array allowedIds works too
    const d2 = recordSecretDiscovered(d1, 'orion_secret_2', ['orion_secret_2']);
    expect(d2.atlas).toEqual({ secrets: ['aurelia_secret_1', 'orion_secret_2'], spottedPois: [] });
    expect(d1.atlas?.secrets).toEqual(['aurelia_secret_1']);

    // POI spotting preserves secrets and scannedCount without mutating previous snapshot
    const d2WithScan: typeof d2 = { ...d2, atlas: { ...d2.atlas!, scannedCount: 4 } };
    expect(recordPoiSpotted(d2WithScan, 'constructor')).toBe(d2WithScan);
    expect(recordPoiSpotted(d2WithScan, 'Invalid Poi')).toBe(d2WithScan);
    const d3 = recordPoiSpotted(d2WithScan, 'calypso_arch');
    expect(d3.atlas).toEqual({
      secrets: ['aurelia_secret_1', 'orion_secret_2'],
      spottedPois: ['calypso_arch'],
      scannedCount: 4,
    });
    expect(d2WithScan.atlas?.spottedPois).toEqual([]);
    expect(recordPoiSpotted(d3, 'calypso_arch')).toBe(d3);
    expect(d3.chart).toBe(chartRef);
    expect(d3.chart).toEqual(chartBefore);
  });

  it('records parkour PB only when strictly faster and rejects invalid course IDs or durations', () => {
    const start = createDefaultDossier();
    const chartRef = start.chart;

    expect(recordParkourBestMs(start, '__proto__', 1000)).toBe(start);
    expect(recordParkourBestMs(start, 'constructor', 1000)).toBe(start);
    expect(recordParkourBestMs(start, 'prototype', 1000)).toBe(start);
    expect(recordParkourBestMs(start, 'Invalid Course', 1000)).toBe(start);
    expect(recordParkourBestMs(start, 'ridge_sprint', 0)).toBe(start);
    expect(recordParkourBestMs(start, 'ridge_sprint', -250)).toBe(start);
    expect(recordParkourBestMs(start, 'ridge_sprint', Number.NaN)).toBe(start);
    expect(recordParkourBestMs(start, 'ridge_sprint', Infinity)).toBe(start);

    const pb1 = recordParkourBestMs(start, 'ridge_sprint', 15000);
    expect(pb1).not.toBe(start);
    expect(start.parkourBestMs).toBeUndefined();
    expect(pb1.parkourBestMs).toEqual({ ridge_sprint: 15000 });
    expect(pb1.chart).toBe(chartRef);

    // Equal or slower durations are ignored
    expect(recordParkourBestMs(pb1, 'ridge_sprint', 15000)).toBe(pb1);
    expect(recordParkourBestMs(pb1, 'ridge_sprint', 15000.01)).toBe(pb1);

    // Strictly faster updates immutably
    const pb2 = recordParkourBestMs(pb1, 'ridge_sprint', 14999.5);
    expect(pb2).not.toBe(pb1);
    expect(pb2.parkourBestMs).toEqual({ ridge_sprint: 14999.5 });
    expect(pb1.parkourBestMs).toEqual({ ridge_sprint: 15000 });
    expect(pb2.chart).toBe(chartRef);

    // Independent course preserves existing PB
    const pb3 = recordParkourBestMs(pb2, 'borealis_drop', 22100);
    expect(pb3.parkourBestMs).toEqual({ ridge_sprint: 14999.5, borealis_drop: 22100 });
    expect(pb2.parkourBestMs).toEqual({ ridge_sprint: 14999.5 });
    expect(pb3.chart).toBe(chartRef);
  });
});
