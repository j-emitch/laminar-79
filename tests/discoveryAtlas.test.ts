import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ATLAS_ENTRIES,
  SECRET_SITE_BY_ID,
  SECRET_SITE_IDS,
  SECRET_SITES,
  SECRET_SITES_BY_WORLD,
  TIER1_LANDMARKS,
  TIER2_POIS,
  checkSecretDiscoveryClaim,
  createEmptyClaimResult,
  createEmptyScannerOutput,
  evaluateHarmonicScanner,
  filterVisibleForNav,
  getAtlasEntriesForWorld,
  getCrownPadSitesForWorld,
  getSecretsForWorld,
  isSecretSiteId,
  toAntiSpoilerSecretCard,
  type SecretClaimMode,
  type WorldTellKind,
} from '../src/sim/discoveryAtlas';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';

const DOSSIER_ID_REGEX = /^[a-z0-9_:-]{1,64}$/;
const EXPECTED_TELLS: readonly WorldTellKind[] = [
  'sun_glint',
  'vapor_plume',
  'aurora_pillar',
  'wildlife_line',
  'magma_glow',
  'coral_beacon',
];
const EXPECTED_CLAIM_MODES: readonly SecretClaimMode[] = [
  'on_foot',
  'parkour',
  'submerged',
  'low_pass',
  'hoverboard',
];
const FORBIDDEN_SCANNER_KEYS = new Set([
  'distance',
  'dist',
  'distanceM',
  'distM',
  'x',
  'y',
  'z',
  'pos',
  'position',
  'coords',
  'coordinates',
  'secretId',
  'id',
  'name',
  'bearingDeg',
  'bearingRad',
  'yaw',
]);

describe('discoveryAtlas', () => {
  it('stays pure TS with zero Three.js or DOM imports', () => {
    const src = readFileSync(resolve(__dirname, '../src/sim/discoveryAtlas.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]three['"]/);
    expect(src).not.toMatch(/\b(window|document|navigator|localStorage|THREE)\b/);
  });

  it('exports a frozen canonical registry of 16+ unique secrets matching dossier ID rules', () => {
    expect(Object.isFrozen(SECRET_SITE_IDS)).toBe(true);
    expect(Object.isFrozen(SECRET_SITES)).toBe(true);
    expect(Object.isFrozen(ATLAS_ENTRIES)).toBe(true);
    expect(SECRET_SITE_IDS.length).toBeGreaterThanOrEqual(16);
    expect(SECRET_SITES.length).toBe(SECRET_SITE_IDS.length);

    const uniqueIds = new Set(SECRET_SITE_IDS);
    expect(uniqueIds.size).toBe(SECRET_SITE_IDS.length);

    for (const id of SECRET_SITE_IDS) {
      expect(DOSSIER_ID_REGEX.test(id)).toBe(true);
      expect(isSecretSiteId(id)).toBe(true);
      expect(SECRET_SITE_BY_ID[id]?.id).toBe(id);
    }
    expect(isSecretSiteId('__proto__')).toBe(false);
    expect(isSecretSiteId('nonexistent_secret')).toBe(false);
  });

  it('enforces 2+ secrets per world with inner/mid (550-1950m) and outer crown-pad (2200-5400m) bands', () => {
    for (const world of FLIGHT_WORLDS) {
      const secrets = getSecretsForWorld(world);
      expect(secrets.length).toBeGreaterThanOrEqual(2);
      expect(SECRET_SITES_BY_WORLD[world]).toBe(secrets);

      const inner = secrets.filter(s => s.band === 'inner_mid');
      const outer = secrets.filter(s => s.band === 'outer_frontier');
      expect(inner.length).toBeGreaterThanOrEqual(1);
      expect(outer.length).toBeGreaterThanOrEqual(1);

      for (const s of inner) {
        const horizDist = Math.hypot(s.pos.x, s.pos.z);
        expect(horizDist).toBeGreaterThanOrEqual(550);
        expect(horizDist).toBeLessThanOrEqual(1950);
        expect(s.requiresCrownPad).toBe(false);
      }

      for (const s of outer) {
        const horizDist = Math.hypot(s.pos.x, s.pos.z);
        expect(horizDist).toBeGreaterThanOrEqual(2200);
        expect(horizDist).toBeLessThanOrEqual(5400);
        expect(s.requiresCrownPad).toBe(true);
      }

      const crownPads = getCrownPadSitesForWorld(world);
      expect(crownPads.length).toBe(outer.length);
      for (const cp of crownPads) {
        expect(cp.requiresCrownPad).toBe(true);
      }

      // Pairwise spacing against other secrets in same world and Tier-1 landmarks
      for (let i = 0; i < secrets.length; i++) {
        for (let j = i + 1; j < secrets.length; j++) {
          const sep = Math.hypot(
            secrets[i].pos.x - secrets[j].pos.x,
            secrets[i].pos.z - secrets[j].pos.z
          );
          expect(sep).toBeGreaterThanOrEqual(250);
        }
      }
      const landmarks = TIER1_LANDMARKS.filter(l => l.worldId === world);
      expect(landmarks.length).toBeGreaterThanOrEqual(3);
      for (const s of secrets) {
        for (const lm of landmarks) {
          const sep = Math.hypot(s.pos.x - lm.pos.x, s.pos.z - lm.pos.z);
          expect(sep).toBeGreaterThanOrEqual(120);
        }
      }
    }
  });

  it('covers all tell kinds, claim modes, scanner/claim bounds, and coordinate-free clues', () => {
    const seenTells = new Set<WorldTellKind>();
    const seenModes = new Set<SecretClaimMode>();

    for (const s of SECRET_SITES) {
      expect(s.tier).toBe(3);
      expect(s.hiddenUntilDiscovered).toBe(true);
      expect(s.scannerRadiusM).toBeGreaterThanOrEqual(400);
      expect(s.scannerRadiusM).toBeLessThanOrEqual(1500);
      expect(s.scannerFreqHz).toBeGreaterThan(0);
      expect(s.claimRadiusM).toBeGreaterThan(0);
      expect(s.claimRadiusM).toBeLessThan(100);
      expect(s.clue.length).toBeGreaterThan(20);
      // Zero digits, coordinate syntax, or distance units in clues
      expect(s.clue).not.toMatch(/\d/);
      expect(s.clue.toLowerCase()).not.toMatch(/\b(lat|lon|coord|coords|coordinate|meter|meters|km|deg|degree|degrees)\b/);
      seenTells.add(s.tellKind);
      seenModes.add(s.claimMode);
    }

    for (const tell of EXPECTED_TELLS) expect(seenTells.has(tell)).toBe(true);
    for (const mode of EXPECTED_CLAIM_MODES) expect(seenModes.has(mode)).toBe(true);
  });

  it('strictly hides Tier-3 secrets in filterVisibleForNav and redacts undiscovered Atlas cards', () => {
    const navAll = filterVisibleForNav(ATLAS_ENTRIES);
    expect(navAll.length).toBe(TIER1_LANDMARKS.length + TIER2_POIS.length);
    expect(navAll.every(e => e.tier !== 3 && !e.hiddenUntilDiscovered)).toBe(true);

    const world: FlightWorld = 'calibration';
    const worldEntries = getAtlasEntriesForWorld(world);
    const [firstSecret, secondSecret] = getSecretsForWorld(world);

    const navNoDisc = filterVisibleForNav(worldEntries);
    expect(navNoDisc.some(e => e.id === firstSecret.id)).toBe(false);
    expect(navNoDisc.some(e => e.id === secondSecret.id)).toBe(false);

    const navOneDisc = filterVisibleForNav(worldEntries, new Set([firstSecret.id]));
    expect(navOneDisc.some(e => e.id === firstSecret.id)).toBe(true);
    expect(navOneDisc.some(e => e.id === secondSecret.id)).toBe(false);

    const redacted = toAntiSpoilerSecretCard(firstSecret);
    expect(redacted.discovered).toBe(false);
    expect('pos' in redacted).toBe(false);
    expect('name' in redacted).toBe(false);
    expect(redacted.clue).toBe(firstSecret.clue);

    const revealed = toAntiSpoilerSecretCard(firstSecret, new Set([firstSecret.id]));
    expect(revealed.discovered).toBe(true);
    if (revealed.discovered) {
      expect(revealed.name).toBe(firstSecret.name);
      expect(revealed.pos).toEqual(firstSecret.pos);
    }
  });

  it('evaluates bearing cones, monotonic signal/pulse, tell threshold, and leaks zero coordinates/distances', () => {
    const target = SECRET_SITE_BY_ID.aurelia_glacier_chime!;
    const out = createEmptyScannerOutput();
    const offset = 300;

    // Facing North (headingRad = 0 -> fwd = (0, -1), right = (1, 0))
    const retAhead = evaluateHarmonicScanner(
      out,
      { x: target.pos.x, y: target.pos.y, z: target.pos.z + offset },
      0,
      'calibration'
    );
    expect(retAhead).toBe(out); // zero-GC out-param reuse
    expect(out.active).toBe(true);
    expect(out.bearingCone).toBe('AHEAD');
    expect(out.signalStrength).toBeGreaterThan(0);
    expect(out.signalStrength).toBeLessThanOrEqual(1);
    expect(out.pulseRateHz).toBeGreaterThan(0.6);
    expect(out.resonanceFreqHz).toBe(target.scannerFreqHz);
    expect(out.tellKind).toBe(target.tellKind); // 300 / 900 -> strong signal >= 0.45

    for (const key of Object.keys(out)) {
      expect(FORBIDDEN_SCANNER_KEYS.has(key)).toBe(false);
    }

    evaluateHarmonicScanner(
      out,
      { x: target.pos.x, y: target.pos.y, z: target.pos.z - offset },
      0,
      'calibration'
    );
    expect(out.bearingCone).toBe('BEHIND');

    evaluateHarmonicScanner(
      out,
      { x: target.pos.x - offset, y: target.pos.y, z: target.pos.z },
      0,
      'calibration'
    );
    expect(out.bearingCone).toBe('RIGHT');

    evaluateHarmonicScanner(
      out,
      { x: target.pos.x + offset, y: target.pos.y, z: target.pos.z },
      0,
      'calibration'
    );
    expect(out.bearingCone).toBe('LEFT');

    // Turned 90 deg left (headingRad = +PI/2 -> fwd = (-1, 0), right = (0, -1))
    evaluateHarmonicScanner(
      out,
      { x: target.pos.x + offset, y: target.pos.y, z: target.pos.z },
      Math.PI / 2,
      'calibration'
    );
    expect(out.bearingCone).toBe('AHEAD');

    evaluateHarmonicScanner(
      out,
      { x: target.pos.x, y: target.pos.y, z: target.pos.z + offset },
      Math.PI / 2,
      'calibration'
    );
    expect(out.bearingCone).toBe('RIGHT');

    // Monotonic strength & pulse rate + tellKind suppressed when weak (< 0.45)
    evaluateHarmonicScanner(
      out,
      { x: target.pos.x, y: target.pos.y, z: target.pos.z + 750 },
      0,
      'calibration'
    );
    const farStrength = out.signalStrength;
    const farPulse = out.pulseRateHz;
    expect(farStrength).toBeGreaterThan(0);
    expect(farStrength).toBeLessThan(0.45);
    expect(out.tellKind).toBeNull();

    evaluateHarmonicScanner(
      out,
      { x: target.pos.x, y: target.pos.y, z: target.pos.z + 200 },
      0,
      'calibration'
    );
    expect(out.signalStrength).toBeGreaterThan(farStrength);
    expect(out.pulseRateHz).toBeGreaterThan(farPulse);
    expect(out.tellKind).toBe(target.tellKind);

    // Standing directly over the secret
    evaluateHarmonicScanner(out, target.pos, 0, 'calibration');
    expect(out.active).toBe(true);
    expect(out.signalStrength).toBe(1);
    expect(out.bearingCone).toBe('AHEAD');

    // Discovered secret disappears and stale fields clear cleanly
    evaluateHarmonicScanner(out, target.pos, 0, 'calibration', new Set([target.id]));
    expect(out.active).toBe(false);
    expect(out.signalStrength).toBe(0);
    expect(out.bearingCone).toBe('NONE');
    expect(out.pulseRateHz).toBe(0);
    expect(out.resonanceFreqHz).toBe(0);
    expect(out.tellKind).toBeNull();

    // Out-of-range and NaN safety
    evaluateHarmonicScanner(out, { x: 0, y: 0, z: 0 }, 0, 'calibration');
    expect(out.active).toBe(false);
    expect(out.bearingCone).toBe('NONE');

    evaluateHarmonicScanner(out, { x: Number.NaN, y: 0, z: 0 }, 0, 'calibration');
    expect(out.active).toBe(false);
    expect(out.bearingCone).toBe('NONE');
  });

  it('validates physical claim radius, mode, depth/AGL guards, and out-param reuse', () => {
    const parkourSite = SECRET_SITE_BY_ID.aurelia_glacier_chime!;
    const out = createEmptyClaimResult();

    // Too far
    const farRes = checkSecretDiscoveryClaim(
      {
        worldId: 'calibration',
        pos: { x: parkourSite.pos.x + 120, y: parkourSite.pos.y, z: parkourSite.pos.z },
        activeMode: 'parkour',
      },
      out
    );
    expect(farRes).toBe(out);
    expect(out.claimed).toBe(false);
    expect(out.wrongModeHint).toBeNull();

    // Inside radius, wrong mode -> hint only, no claim
    checkSecretDiscoveryClaim(
      {
        worldId: 'calibration',
        pos: { x: parkourSite.pos.x + 10, y: parkourSite.pos.y, z: parkourSite.pos.z },
        activeMode: 'on_foot',
      },
      out
    );
    expect(out.claimed).toBe(false);
    expect(out.secretId).toBeNull();
    expect(out.wrongModeHint).toBe('parkour');

    // Inside radius, right mode -> claimed
    checkSecretDiscoveryClaim(
      {
        worldId: 'calibration',
        pos: { x: parkourSite.pos.x + 10, y: parkourSite.pos.y, z: parkourSite.pos.z },
        activeMode: 'parkour',
      },
      out
    );
    expect(out.claimed).toBe(true);
    expect(out.secretId).toBe(parkourSite.id);
    expect(out.entry).toBe(parkourSite);
    expect(out.wrongModeHint).toBeNull();

    // Already discovered -> no re-claim
    checkSecretDiscoveryClaim(
      {
        worldId: 'calibration',
        pos: parkourSite.pos,
        activeMode: 'parkour',
        discoveredSet: new Set([parkourSite.id]),
      },
      out
    );
    expect(out.claimed).toBe(false);

    // Submerged guard
    const subSite = SECRET_SITE_BY_ID.pelagia_sunken_astrolabe!;
    checkSecretDiscoveryClaim(
      {
        worldId: 'twin_mirrors',
        pos: subSite.pos,
        activeMode: 'submerged',
        waterDepthM: 0.5,
      },
      out
    );
    expect(out.claimed).toBe(false);

    checkSecretDiscoveryClaim(
      {
        worldId: 'twin_mirrors',
        pos: subSite.pos,
        activeMode: 'submerged',
        waterDepthM: 8,
      },
      out
    );
    expect(out.claimed).toBe(true);
    expect(out.secretId).toBe(subSite.id);

    // Low-pass AGL guard
    const lowPassSite = SECRET_SITE_BY_ID.orion_lagrange_monolith!;
    checkSecretDiscoveryClaim(
      {
        worldId: 'roche_slingshot',
        pos: lowPassSite.pos,
        activeMode: 'low_pass',
        aglM: 220,
      },
      out
    );
    expect(out.claimed).toBe(false);

    checkSecretDiscoveryClaim(
      {
        worldId: 'roche_slingshot',
        pos: lowPassSite.pos,
        activeMode: 'low_pass',
        aglM: 35,
      },
      out
    );
    expect(out.claimed).toBe(true);
    expect(out.secretId).toBe(lowPassSite.id);

    // NaN safety
    checkSecretDiscoveryClaim(
      {
        worldId: 'calibration',
        pos: { x: Number.NaN, y: 0, z: 0 },
        activeMode: 'parkour',
      },
      out
    );
    expect(out.claimed).toBe(false);
    expect(out.secretId).toBeNull();
  });
});
