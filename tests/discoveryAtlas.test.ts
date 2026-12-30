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
  formatSecretDisplayName,
  getAtlasEntriesForWorld,
  getCrownPadSitesForWorld,
  getSecretsForWorld,
  isSecretSiteId,
  toAntiSpoilerSecretCard,
  type SecretClaimMode,
  type WorldTellKind,
} from '../src/sim/discoveryAtlas';
import { getClimatePreset } from '../src/sim/climate';
import { FLIGHT_WORLDS, type FlightWorld } from '../src/sim/flightMastery';
import { RegionTerrain } from '../src/sim/regionTerrain';
import {
  radialClusterCoord,
  TERRAIN_CENTER_X,
  TERRAIN_CENTER_Z,
  TERRAIN_SPAN,
} from '../src/sim/swell';
import { getWorldLandingDocks, sampleDockSurface } from '../src/sim/surface/shoreDocksData';
import {
  TerrainField,
  getClimateIdForBiome,
  getTerrainPreset,
  type TerrainBiomeId,
} from '../src/sim/terrain';
import {
  buildWorldInteractables,
  createNearestInteractableResult,
  findNearestInteractable,
  stepInteractableAction,
} from '../src/sim/worldInteractions';

const WORLD_BIOME: Readonly<Record<FlightWorld, TerrainBiomeId>> = {
  calibration: 'aurelia_mesa',
  twin_mirrors: 'saturnia_spires',
  roche_slingshot: 'orion_ridge',
  grand_harmonic: 'hyperion_trench',
  velvet_shear: 'calypso_canyon',
  vulcan_caldera: 'obsidian_caldera',
  borealis_fjord: 'aurora_fjord',
  free_flight: 'orrery_lab',
};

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

    // Low-pass AGL guard emits wrongModeHint='low_pass' instead of silent miss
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
    expect(out.wrongModeHint).toBe('low_pass');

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
    expect(out.wrongModeHint).toBeNull();

    // 'windsurf' is accepted directly by SecretClaimContext.activeMode and hints required claimMode
    checkSecretDiscoveryClaim(
      {
        worldId: 'roche_slingshot',
        pos: lowPassSite.pos,
        activeMode: 'windsurf',
        aglM: 20,
      },
      out
    );
    expect(out.claimed).toBe(false);
    expect(out.wrongModeHint).toBe('low_pass');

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

  it('derives all 25 TIER1_LANDMARKS within <= 1.0 m XZ & Y of placeLandmarksForBiome()', () => {
    expect(TIER1_LANDMARKS.length).toBe(25);
    for (const lm of TIER1_LANDMARKS) {
      const biome = WORLD_BIOME[lm.worldId];
      const preset = getTerrainPreset(biome);
      const tf = new TerrainField(preset);
      const rt = new RegionTerrain();
      rt.extended = true;
      rt.reset(preset);

      const tfMatch = tf.placeLandmarksForBiome().find((item) => item.id === lm.id);
      const rtMatch = rt.placeLandmarksForBiome().find((item) => item.id === lm.id);
      expect(tfMatch, `missing ${lm.id} in TerrainField`).toBeDefined();
      expect(rtMatch, `missing ${lm.id} in RegionTerrain`).toBeDefined();

      expect(lm.name).toBe(tfMatch!.name);
      expect(lm.landmarkTag).toBe(tfMatch!.poiTag);
      expect(Math.hypot(lm.pos.x - tfMatch!.pos.x, lm.pos.z - tfMatch!.pos.z)).toBeLessThanOrEqual(1.0);
      expect(Math.abs(lm.pos.y - tfMatch!.pos.y)).toBeLessThanOrEqual(1.0);
      expect(Math.hypot(lm.pos.x - rtMatch!.pos.x, lm.pos.z - rtMatch!.pos.z)).toBeLessThanOrEqual(1.0);
      expect(Math.abs(lm.pos.y - rtMatch!.pos.y)).toBeLessThanOrEqual(1.0);
    }
  });

  it('grounds all 16 TIER2_POIS on verified dry terrain or rendered dock decks (0 underground, 0 over deep water)', () => {
    expect(TIER2_POIS.length).toBe(16);
    for (const worldId of FLIGHT_WORLDS) {
      const biome = WORLD_BIOME[worldId];
      const preset = getTerrainPreset(biome);
      const rt = new RegionTerrain();
      rt.extended = true;
      rt.reset(preset);
      const climate = getClimatePreset(preset.climateId ?? getClimateIdForBiome(biome));
      const docks = getWorldLandingDocks(biome, rt, climate);
      const worldPois = TIER2_POIS.filter((p) => p.worldId === worldId);
      expect(worldPois.length).toBe(2);

      const sep = Math.hypot(
        worldPois[0].pos.x - worldPois[1].pos.x,
        worldPois[0].pos.z - worldPois[1].pos.z
      );
      expect(sep).toBeGreaterThanOrEqual(100);

      for (const poi of worldPois) {
        const gY = rt.heightAt(poi.pos.x, poi.pos.z);
        const wY = rt.waterHeightAt(poi.pos.x, poi.pos.z);
        const dockSample = sampleDockSurface(docks, poi.pos.x, poi.pos.z);

        if (poi.poiKind === 'dock') {
          expect(dockSample?.onDock, `${poi.id} must sit on a landing dock deck`).toBe(true);
          expect(Math.abs(poi.pos.y - dockSample!.deckY), `${poi.id} deckY mismatch`).toBeLessThanOrEqual(0.05);
        } else {
          expect(
            wY <= -900 || gY > wY,
            `${poi.id} must be on dry terrain (gY=${gY.toFixed(2)}, wY=${wY.toFixed(2)})`
          ).toBe(true);
          expect(Math.abs(poi.pos.y - gY), `${poi.id} groundY mismatch`).toBeLessThanOrEqual(0.05);
        }

        for (const lm of TIER1_LANDMARKS.filter((l) => l.worldId === worldId)) {
          expect(Math.hypot(poi.pos.x - lm.pos.x, poi.pos.z - lm.pos.z)).toBeGreaterThanOrEqual(60);
        }
        for (const s of SECRET_SITES.filter((sec) => sec.worldId === worldId)) {
          expect(Math.hypot(poi.pos.x - s.pos.x, poi.pos.z - s.pos.z)).toBeGreaterThanOrEqual(200);
        }
      }
    }
  });

  it('seats all 16 Tier-3 SECRET_SITES on/above RegionTerrain(extended = true) ground (2 submerged below waterLevel and above seabed)', () => {
    expect(SECRET_SITES.length).toBe(16);
    const submergedIds: string[] = [];

    for (const s of SECRET_SITES) {
      const biome = WORLD_BIOME[s.worldId];
      const preset = getTerrainPreset(biome);
      const rt = new RegionTerrain();
      rt.extended = true;
      rt.reset(preset);

      const gY = rt.heightAt(s.pos.x, s.pos.z);
      const wY = rt.waterHeightAt(s.pos.x, s.pos.z);
      expect(Number.isFinite(gY), `${s.id} groundY must be finite`).toBe(true);

      if (s.claimMode === 'submerged') {
        submergedIds.push(s.id);
        expect(wY, `${s.id} must lie in water`).toBeGreaterThan(-900);
        expect(s.pos.y, `${s.id} must sit below waterLevel`).toBeLessThan(wY);
        expect(s.pos.y, `${s.id} must sit at or above seabed`).toBeGreaterThanOrEqual(gY - 0.05);
      } else {
        expect(
          wY <= -900 || gY > wY,
          `${s.id} must sit over dry terrain (gY=${gY.toFixed(2)}, wY=${wY.toFixed(2)})`
        ).toBe(true);
        expect(
          s.pos.y,
          `${s.id} must sit at or above extended terrain ground (y=${s.pos.y}, gY=${gY.toFixed(2)})`
        ).toBeGreaterThanOrEqual(gY - 0.05);
        expect(
          s.pos.y - gY,
          `${s.id} must stay grounded on extended terrain (y=${s.pos.y}, gY=${gY.toFixed(2)})`
        ).toBeLessThanOrEqual(1.5);
      }

      if (s.band === 'outer_frontier') {
        let shelfSum = 0;
        const samples = 24;
        for (let i = 0; i < samples; i++) {
          const a = (i / samples) * Math.PI * 2;
          shelfSum += rt.heightAt(s.pos.x + Math.cos(a) * 550, s.pos.z + Math.sin(a) * 550);
        }
        const shelfAvg = shelfSum / samples;
        expect(
          Math.abs(s.pos.y - shelfAvg),
          `${s.id} crown pad should stay harmonized with surrounding shelf (y=${s.pos.y}, shelfAvg=${shelfAvg.toFixed(1)})`
        ).toBeLessThanOrEqual(100);
      }
    }

    expect(submergedIds.sort()).toEqual(['gaia_pelagic_vault', 'pelagia_sunken_astrolabe']);
  });

  it('formats secret display names as human titles and never raw snake_case IDs', () => {
    for (const id of SECRET_SITE_IDS) {
      const display = formatSecretDisplayName(id);
      expect(display).toBe(SECRET_SITE_BY_ID[id]!.name);
      expect(display).not.toContain('_');
      expect(display).not.toBe(id);
    }
    expect(formatSecretDisplayName('custom_ridge_beacon')).toBe('Custom Ridge Beacon');
    expect(formatSecretDisplayName('   ')).toBe('Unknown Signal');
    expect(formatSecretDisplayName('__proto__')).not.toContain('_');
  });

  it('excludes requiresCrownPad secrets when includeOuterFrontier is false', () => {
    const scanOut = createEmptyScannerOutput();
    const claimOut = createEmptyClaimResult();

    for (const site of SECRET_SITES) {
      if (site.requiresCrownPad) {
        // Default / true locks and claims normally
        evaluateHarmonicScanner(scanOut, site.pos, 0, site.worldId);
        expect(scanOut.active, `${site.id} default scanner lock`).toBe(true);

        // Sortie (includeOuterFrontier = false) returns 0 locks
        evaluateHarmonicScanner(scanOut, site.pos, 0, site.worldId, undefined, false);
        expect(scanOut.active, `${site.id} Sortie must not lock`).toBe(false);
        expect(scanOut.signalStrength).toBe(0);
        expect(scanOut.bearingCone).toBe('NONE');

        // Default / true claims normally (with satisfying depth/AGL)
        checkSecretDiscoveryClaim(
          {
            worldId: site.worldId,
            pos: site.pos,
            activeMode: site.claimMode,
            waterDepthM: 10,
            aglM: 25,
          },
          claimOut
        );
        expect(claimOut.claimed, `${site.id} default claim`).toBe(true);

        // Sortie (includeOuterFrontier = false) refuses claim and leaks no wrongModeHint
        checkSecretDiscoveryClaim(
          {
            worldId: site.worldId,
            pos: site.pos,
            activeMode: site.claimMode,
            waterDepthM: 10,
            aglM: 25,
            includeOuterFrontier: false,
          },
          claimOut
        );
        expect(claimOut.claimed, `${site.id} Sortie must not claim`).toBe(false);
        expect(claimOut.secretId).toBeNull();
        expect(claimOut.wrongModeHint).toBeNull();
      } else {
        // Inner/mid secrets remain lockable even when includeOuterFrontier = false
        evaluateHarmonicScanner(scanOut, site.pos, 0, site.worldId, undefined, false);
        expect(scanOut.active, `${site.id} inner secret must lock in Sortie`).toBe(true);
      }
    }
  });

  it('requires free-diving to reach and complete deep Pelagia submerged recorder_buoy props (> 4.5m)', () => {
    const rt = new RegionTerrain(getTerrainPreset('saturnia_spires'));
    rt.extended = true;
    const reg = buildWorldInteractables(
      'twin_mirrors',
      (x, z) => rt.heightAt(x, z),
      (x, z) => rt.waterHeightAt(x, z)
    );
    const out = createNearestInteractableResult();

    for (const id of ['pelagia_buoy_channel', 'pelagia_buoy_lagoon']) {
      const buoy = reg.items.find((it) => it.id === id)!;
      expect(buoy).toBeDefined();
      expect(buoy.submerged).toBe(true);
      expect(buoy.waterHeight).toBeGreaterThan(buoy.pos.y + 5);

      // Surface swimming directly above deep buoy (> 4.5m submerged) must NOT allow salvage.
      findNearestInteractable(out, reg, {
        x: buoy.pos.x + 2.0,
        y: buoy.waterHeight,
        z: buoy.pos.z,
      });
      expect(out.found, `${id} unreachable from water surface`).toBe(false);

      // Free-diving down to the buoy depth reaches and completes it cleanly.
      findNearestInteractable(out, reg, {
        x: buoy.pos.x + 2.0,
        y: buoy.pos.y,
        z: buoy.pos.z,
      });
      expect(out.found, `${id} found while diving`).toBe(true);
      expect(out.item).toBe(buoy);
      expect(out.canInteract, `${id} canInteract while diving`).toBe(true);

      // Completing [E] interaction with scanner succeeds cleanly
      let completed = false;
      for (let i = 0; i < 80; i++) {
        if (stepInteractableAction(buoy, 0.05, true, 'scanner')) completed = true;
      }
      expect(completed, `${id} completes while diving`).toBe(true);
      expect(buoy.completed).toBe(true);

      // Not reachable high overhead in flight
      findNearestInteractable(
        out,
        reg,
        { x: buoy.pos.x, y: buoy.waterHeight + 12, z: buoy.pos.z },
        14,
        true
      );
      expect(out.found, `${id} unreachable from +12m above water`).toBe(false);
    }
  });

  it('unifies same-named TIER2_POIS and worldInteractions coordinates within <= 25m on dry grounded terrain', () => {
    const pairs: Array<{ worldId: FlightWorld; poiId: string; interactableIds: string[] }> = [
      {
        worldId: 'calibration',
        poiId: 'aurelia_east_ridge_beacon',
        interactableIds: ['aurelia_windsock_alpha', 'aurelia_ice_core_beacon'],
      },
      {
        worldId: 'grand_harmonic',
        poiId: 'sahara_oasis_well',
        interactableIds: ['sahara_mirage_oasis_well'],
      },
      {
        worldId: 'vulcan_caldera',
        poiId: 'vulcan_thermal_shelter',
        interactableIds: ['vulcan_thermal_shelter'],
      },
      {
        worldId: 'free_flight',
        poiId: 'gaia_divide_cairn',
        interactableIds: ['gaia_cairn_alpine'],
      },
    ];

    for (const pair of pairs) {
      const poi = TIER2_POIS.find((p) => p.id === pair.poiId)!;
      expect(poi, `missing POI ${pair.poiId}`).toBeDefined();
      const rt = new RegionTerrain(getTerrainPreset(WORLD_BIOME[pair.worldId]));
      rt.extended = true;
      const reg = buildWorldInteractables(
        pair.worldId,
        (x, z) => rt.heightAt(x, z),
        (x, z) => rt.waterHeightAt(x, z)
      );

      for (const wid of pair.interactableIds) {
        const item = reg.items.find((it) => it.id === wid)!;
        expect(item, `missing interactable ${wid}`).toBeDefined();
        const dist = Math.hypot(poi.pos.x - item.pos.x, poi.pos.z - item.pos.z);
        expect(dist, `${pair.poiId} <-> ${wid} dist=${dist.toFixed(2)}m`).toBeLessThanOrEqual(25);
        const wY = rt.waterHeightAt(item.pos.x, item.pos.z);
        expect(wY <= -900 || item.groundHeight > wY + 0.5, `${wid} must stay dry`).toBe(true);
        const sample = rt.sample({ x: item.pos.x, y: item.groundHeight, z: item.pos.z });
        expect(sample.normal.y, `${wid} gentle ground`).toBeGreaterThanOrEqual(0.7);
      }
    }
  });

  it('grounds all 7 bare Tier-2 POIs dryly with |meshTriY - exactY| <= 0.35m and zero burying', () => {
    const barePoiIds = [
      'aurelia_tarn_shore',
      'pelagia_reef_shelf',
      'orion_tarn_overlook',
      'orion_slate_shelf',
      'sahara_salt_flats',
      'calypso_mist_alcove',
      'borealis_ice_cove',
    ] as const;

    const segs = 256;
    const cols = segs + 1;
    const half = TERRAIN_SPAN * 0.5;
    const axisX = new Float32Array(cols);
    const axisZ = new Float32Array(cols);
    for (let g = 0; g < cols; g++) {
      const c = radialClusterCoord((g / segs) * 2 - 1) * half;
      axisX[g] = TERRAIN_CENTER_X + c;
      axisZ[g] = TERRAIN_CENTER_Z + c;
    }
    const findCell = (axis: Float32Array, v: number): number => {
      let lo = 0;
      let hi = segs - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (axis[mid] <= v) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };

    for (const id of barePoiIds) {
      const poi = TIER2_POIS.find((p) => p.id === id);
      expect(poi, `missing bare T2 POI ${id}`).toBeDefined();
      const rt = new RegionTerrain(getTerrainPreset(WORLD_BIOME[poi!.worldId]));
      rt.extended = true;
      const gY = rt.heightAt(poi!.pos.x, poi!.pos.z);
      const wY = rt.waterHeightAt(poi!.pos.x, poi!.pos.z);
      expect(poi!.pos.y, `${id} exact groundY`).toBeCloseTo(gY, 4);
      expect(wY <= -900 || gY > wY + 0.5, `${id} stays dry`).toBe(true);
      const sample = rt.sample({ x: poi!.pos.x, y: gY, z: poi!.pos.z });
      expect(sample.normal.y, `${id} flat footing`).toBeGreaterThanOrEqual(0.9);

      const gx = findCell(axisX, poi!.pos.x);
      const gz = findCell(axisZ, poi!.pos.z);
      const x0 = axisX[gx];
      const x1 = axisX[gx + 1];
      const z0 = axisZ[gz];
      const z1 = axisZ[gz + 1];
      const tx = (poi!.pos.x - x0) / (x1 - x0);
      const tz = (poi!.pos.z - z0) / (z1 - z0);
      const ha = rt.heightAt(x0, z0);
      const hb = rt.heightAt(x1, z0);
      const hc = rt.heightAt(x0, z1);
      const hd = rt.heightAt(x1, z1);
      const triY =
        tx + tz <= 1
          ? ha + (hb - ha) * tx + (hc - ha) * tz
          : hd + (hc - hd) * (1 - tx) + (hb - hd) * (1 - tz);
      expect(Math.abs(triY - gY), `${id} meshTriY diff=${(triY - gY).toFixed(2)}m`).toBeLessThanOrEqual(0.35);
    }
  });
});
