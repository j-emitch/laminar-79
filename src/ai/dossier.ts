import { readRescueLog, type RescueLog } from '../campaign/rescueLog';
import { CRAFT_CATALOG, UPGRADE_CATALOG } from '../campaign/crafts';
import { createFlight, flightOf, isFlightWorld, readFlightChart, supportRating, type FlightChart } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import type { AircraftState, CraftTierId, CraftUpgrades } from '../sim/types';

export type ManeuverToken =
  | 'break_L'
  | 'break_R'
  | 'vertical'
  | 'extend'
  | 'wake_ride'
  | 'soar';

export type RivalMood = 'curious' | 'respectful' | 'obsessed' | 'grudging_ally';

export interface FieldAtlasSave {
  secrets: string[];
  spottedPois: string[];
  scannedCount?: number;
}

export interface PlayerDossier {
  chart: FlightChart;
  chorus: RescueLog;
  xp: number;
  credits: number;
  selectedTier: CraftTierId;
  unlockedTiers: CraftTierId[];
  upgrades: CraftUpgrades;
  completedEncounters: string[];
  rivalMoods: Record<string, RivalMood>;
  // Behavioral telemetry read by Jev across sessions
  lastManeuvers: ManeuverToken[];
  breakLeftCount: number;
  breakRightCount: number;
  verticalCount: number;
  soarCount: number;
  stallCount: number;
  feintAttempts: number;
  feintBites: number;
  avgAoAAggression: number; // 0..1
  salutesGiven: number;
  stalledRivalsSpared: number;
  stalledRivalsStruck: number;
  // Brier-calibrated prediction tracking ("The Chorus reads you at XX%")
  predictionSamples: number;
  brierSum: number;
  readabilityPct: number; // 50% (unreadable Flow master) .. 95% (predictable novice)
  // Peak personal telemetry (single source of truth for worlds visited remains chart.discoveries)
  maxMachReached?: number;
  maxGLoaded?: number;
  bestFlowChain?: number;
  // Optional Field Atlas & Parkour PB persistence (strictly separate from chart)
  atlas?: FieldAtlasSave;
  parkourBestMs?: Record<string, number>;
}

const STORAGE_KEY = 'laminar79_player_dossier_v1';

export function createDefaultDossier(): PlayerDossier {
  return {
    chart: readFlightChart(null),
    chorus: readRescueLog(null, false),
    xp: 0,
    credits: 200,
    selectedTier: 'sol_drifter',
    unlockedTiers: ['sol_drifter'],
    upgrades: {
      governorStripped: false,
      counterRotatingRotor: false,
      harmonicCapacitor: false,
      vortexSculptor: false,
      laminarBoundaryPump: false,
    },
    completedEncounters: [],
    rivalMoods: {
      velvet_shear: 'curious',
      studio_54b: 'curious',
      studio_54c: 'curious',
      grand_harmonic: 'curious',
      periapsis_79: 'curious',
      ignis_01: 'curious',
      vapor_79: 'curious',
    },
    lastManeuvers: [],
    breakLeftCount: 1,
    breakRightCount: 1,
    verticalCount: 1,
    soarCount: 0,
    stallCount: 0,
    feintAttempts: 0,
    feintBites: 0,
    avgAoAAggression: 0.45,
    salutesGiven: 0,
    stalledRivalsSpared: 0,
    stalledRivalsStruck: 0,
    predictionSamples: 0,
    brierSum: 0,
    readabilityPct: 74, // Early initiates start readable; mastering Flow drives this toward 50%!
    maxMachReached: 0,
    maxGLoaded: 1,
    bestFlowChain: 0,
  };
}

const VALID_MANEUVERS = new Set<ManeuverToken>([
  'break_L',
  'break_R',
  'vertical',
  'extend',
  'wake_ride',
  'soar',
]);

const ATLAS_ID_RE = /^[a-z0-9_:-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_ATLAS_SECRETS = 64;
const MAX_ATLAS_POIS = 256;
const MAX_PARKOUR_COURSES = 64;

function isSafeAtlasId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    !FORBIDDEN_KEYS.has(value) &&
    ATLAS_ID_RE.test(value)
  );
}

function sanitizeIdList(raw: unknown, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const item: unknown = raw[i];
    if (!isSafeAtlasId(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function readFieldAtlas(raw: unknown): FieldAtlasSave | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const secrets = hasOwn(rec, 'secrets') ? sanitizeIdList(rec.secrets, MAX_ATLAS_SECRETS) : [];
  const spottedPois = hasOwn(rec, 'spottedPois') ? sanitizeIdList(rec.spottedPois, MAX_ATLAS_POIS) : [];
  const scannedRaw = hasOwn(rec, 'scannedCount') ? rec.scannedCount : undefined;
  const hasValidScanned =
    typeof scannedRaw === 'number' && Number.isSafeInteger(scannedRaw) && scannedRaw >= 0;
  if (secrets.length === 0 && spottedPois.length === 0 && !hasValidScanned) {
    return undefined;
  }
  const atlas: FieldAtlasSave = { secrets, spottedPois };
  if (hasValidScanned) {
    atlas.scannedCount = scannedRaw;
  }
  return atlas;
}

function readParkourBestMs(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  let count = 0;
  for (const key of Object.keys(rec)) {
    if (count >= MAX_PARKOUR_COURSES) break;
    if (!hasOwn(rec, key) || !isSafeAtlasId(key)) continue;
    const ms = rec[key];
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) continue;
    out[key] = ms;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

export function loadDossier(): PlayerDossier {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return createDefaultDossier();
    const parsedRaw: unknown = JSON.parse(raw);
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      return createDefaultDossier();
    }
    const parsed = parsedRaw as Partial<PlayerDossier>;
    const def = createDefaultDossier();
    const safeManeuvers = Array.isArray(parsed.lastManeuvers)
      ? parsed.lastManeuvers.filter((m): m is ManeuverToken => VALID_MANEUVERS.has(m as ManeuverToken)).slice(-24)
      : def.lastManeuvers;
    const safeCompleted = Array.isArray(parsed.completedEncounters)
      ? parsed.completedEncounters.filter((id): id is string => typeof id === 'string')
      : def.completedEncounters;
    // Never spread untrusted saves into the live model. Preserve valid v1 fields independently.
    for (const key of [
      'xp', 'credits', 'breakLeftCount', 'breakRightCount', 'verticalCount', 'soarCount',
      'stallCount', 'feintAttempts', 'feintBites', 'salutesGiven', 'stalledRivalsSpared',
      'stalledRivalsStruck', 'predictionSamples', 'brierSum', 'avgAoAAggression', 'readabilityPct',
      'maxMachReached', 'maxGLoaded', 'bestFlowChain',
    ] as const) {
      const n = parsed[key];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) continue;
      if (key === 'avgAoAAggression' && n > 1) continue;
      if (key === 'readabilityPct' && n > 100) continue;
      if (key === 'maxMachReached' && n > 25) continue;
      if (key === 'maxGLoaded' && n > 60) continue;
      if (key === 'bestFlowChain' && (!Number.isSafeInteger(n) || n > 10)) continue;
      if (
        key !== 'avgAoAAggression' &&
        key !== 'brierSum' &&
        key !== 'maxMachReached' &&
        key !== 'maxGLoaded' &&
        !Number.isSafeInteger(n)
      ) continue;
      def[key] = n;
    }
    for (const { id } of CRAFT_CATALOG) {
      if (Array.isArray(parsed.unlockedTiers) && parsed.unlockedTiers.includes(id) &&
          !def.unlockedTiers.includes(id)) def.unlockedTiers.push(id);
      if (parsed.selectedTier === id && def.unlockedTiers.includes(id)) def.selectedTier = id;
    }
    for (const { id } of UPGRADE_CATALOG) def.upgrades[id] = parsed.upgrades?.[id] === true;
    for (const id of Object.keys(def.rivalMoods)) {
      const mood = parsed.rivalMoods?.[id];
      if (mood === 'curious' || mood === 'respectful' || mood === 'obsessed' || mood === 'grudging_ally') {
        def.rivalMoods[id] = mood;
      }
    }
    def.lastManeuvers = safeManeuvers;
    def.completedEncounters = safeCompleted;
    def.chart = readFlightChart(parsed.chart);
    def.chorus = readRescueLog(parsed.chorus, supportRating(def.chart) === 15);
    if (hasOwn(parsedRaw, 'atlas')) {
      const safeAtlas = readFieldAtlas(parsed.atlas);
      if (safeAtlas) def.atlas = safeAtlas;
    }
    if (hasOwn(parsedRaw, 'parkourBestMs')) {
      const safeParkour = readParkourBestMs(parsed.parkourBestMs);
      if (safeParkour) def.parkourBestMs = safeParkour;
    }
    return def;
  } catch {
    return createDefaultDossier();
  }
}

export function hydrateChart(player: Pick<AircraftState, 'flight'>, world: string, dossier: PlayerDossier) {
  player.flight ??= createFlight(isFlightWorld(world) ? world : undefined);
  const flight = flightOf(player);
  flight.chart = readFlightChart(dossier.chart);
  return flight;
}

/** Compare against a detached snapshot after all substeps, including any world handoff. */
export function saveChartChanges(player: Pick<AircraftState, 'flight'>, dossier: PlayerDossier): void {
  const live = flightOf(player).chart;
  const saved = dossier.chart;
  if (live.qualifications.length === saved.qualifications.length &&
      live.discoveries.length === saved.discoveries.length &&
      live.discoveries.every((world, i) => world === saved.discoveries[i])) return;
  dossier.chart = readFlightChart(live);
  saveDossier(dossier);
}

export function saveDossier(dossier: PlayerDossier): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(dossier));
  } catch {
    // Ignore storage quota / SSR errors
  }
}

/**
 * Classify the player's current physical aerodynamic maneuver from live 120Hz flight telemetry.
 */
export function classifyPlayerManeuver(player: AircraftState): ManeuverToken {
  if (player.aero.soarBoostPulse > 0.35 || (player.flowSample.shearProximity > 0.5 && player.aero.energyRate > 6)) {
    return 'soar';
  }
  if (player.flowSample.wakeUpwash > 3.5) {
    return 'wake_ride';
  }
  if (Math.abs(player.controls.pitch) > 0.55 && player.aero.gLoad > 2.2) {
    return 'vertical';
  }
  if (player.controls.roll < -0.45) {
    return 'break_L';
  }
  if (player.controls.roll > 0.45) {
    return 'break_R';
  }
  return 'extend';
}

/**
 * Continuously update personal peak Mach, G-load, and flow chain without heap allocations.
 * Returns true only if any peak increased.
 */
export function updateDossierPeaks(dossier: PlayerDossier, player: AircraftState): boolean {
  let changed = false;

  const machRaw = player.aero.machNumber;
  if (typeof machRaw === 'number' && Number.isFinite(machRaw) && machRaw >= 0) {
    const mach = clamp(machRaw, 0, 25);
    const prevMach =
      typeof dossier.maxMachReached === 'number' && Number.isFinite(dossier.maxMachReached)
        ? dossier.maxMachReached
        : 0;
    if (mach > prevMach) {
      dossier.maxMachReached = mach;
      changed = true;
    }
  }

  const gRaw = player.aero.gLoad;
  if (typeof gRaw === 'number' && Number.isFinite(gRaw)) {
    const gAbs = clamp(Math.abs(gRaw), 0, 60);
    const prevG =
      typeof dossier.maxGLoaded === 'number' && Number.isFinite(dossier.maxGLoaded)
        ? dossier.maxGLoaded
        : 1;
    if (gAbs > prevG) {
      dossier.maxGLoaded = gAbs;
      changed = true;
    }
  }

  const rankRaw = player.aero.flowChainRank;
  const flightChainRaw = player.flight?.flowChain;
  let chain = 0;
  if (typeof rankRaw === 'number' && Number.isFinite(rankRaw) && rankRaw > chain) {
    chain = rankRaw;
  }
  if (typeof flightChainRaw === 'number' && Number.isFinite(flightChainRaw) && flightChainRaw > chain) {
    chain = flightChainRaw;
  }
  chain = Math.floor(clamp(chain, 0, 10));
  const prevChain =
    typeof dossier.bestFlowChain === 'number' && Number.isFinite(dossier.bestFlowChain)
      ? dossier.bestFlowChain
      : 0;
  if (chain > prevChain) {
    dossier.bestFlowChain = chain;
    changed = true;
  }

  return changed;
}

export function recordPlayerManeuver(dossier: PlayerDossier, move: ManeuverToken, player: AircraftState): void {
  const last = dossier.lastManeuvers[dossier.lastManeuvers.length - 1];
  if (last !== move) {
    dossier.lastManeuvers.push(move);
    if (dossier.lastManeuvers.length > 8) dossier.lastManeuvers.shift();
  }
  if (move === 'break_L') dossier.breakLeftCount += 1;
  if (move === 'break_R') dossier.breakRightCount += 1;
  if (move === 'vertical') dossier.verticalCount += 1;
  if (move === 'soar') dossier.soarCount += 1;
  if (player.aero.isStalled) dossier.stallCount += 1;

  const instAgg = clamp(Math.abs(player.aero.alpha) / 0.28, 0, 1);
  dossier.avgAoAAggression = dossier.avgAoAAggression * 0.92 + instAgg * 0.08;
  updateDossierPeaks(dossier, player);
}

/**
 * Update Brier-calibrated "Chorus Readability" percentage when verifying a Jev prediction
 * against the player's actual move ~1.4s later.
 */
export function scorePredictionBrier(
  dossier: PlayerDossier,
  predictedMove: ManeuverToken,
  actualMove: ManeuverToken,
  confidenceP = 0.72
): void {
  const outcome = predictedMove === actualMove ? 1 : 0;
  const p = clamp(confidenceP, 0.1, 0.95);
  const brier = (p - outcome) ** 2; // 0 = perfect read, 0.25 = coin flip, >0.5 = outsmarted!
  dossier.predictionSamples += 1;
  dossier.brierSum += brier;

  // Exponentially weighted display metric: 50% (unreadable coin-flip Flow) .. 94% (read like an open book)
  const sampleRead = outcome === 1 ? 82 + p * 12 : 46 - (p - 0.5) * 18;
  dossier.readabilityPct = Math.round(
    clamp(dossier.readabilityPct * 0.84 + sampleRead * 0.16, 44, 95)
  );
}

export function summarizeDossierForJev(dossier: PlayerDossier): string {
  const totalBreaks = Math.max(1, dossier.breakLeftCount + dossier.breakRightCount);
  const leftBiasPct = Math.round((dossier.breakLeftCount / totalBreaks) * 100);
  const recent = dossier.lastManeuvers.slice(-5).join(',') || 'none';
  const peakMach =
    typeof dossier.maxMachReached === 'number' && Number.isFinite(dossier.maxMachReached)
      ? dossier.maxMachReached
      : 0;
  const peakG =
    typeof dossier.maxGLoaded === 'number' && Number.isFinite(dossier.maxGLoaded)
      ? dossier.maxGLoaded
      : 1;
  const bestChain =
    typeof dossier.bestFlowChain === 'number' && Number.isFinite(dossier.bestFlowChain)
      ? dossier.bestFlowChain
      : 0;
  return [
    `tier:${dossier.selectedTier}`,
    `recent5:[${recent}]`,
    `breakL:${leftBiasPct}%`,
    `soars:${dossier.soarCount}`,
    `stalls:${dossier.stallCount}`,
    `aoaAgg:${dossier.avgAoAAggression.toFixed(2)}`,
    `peakMach:${peakMach.toFixed(2)}`,
    `peakG:${peakG.toFixed(1)}`,
    `bestChain:${bestChain}`,
    `honor(salutes:${dossier.salutesGiven},spared:${dossier.stalledRivalsSpared},cheap:${dossier.stalledRivalsStruck})`,
    `readPct:${dossier.readabilityPct}%`,
  ].join(' ');
}

/**
 * Purely record a discovered Field Atlas secret without mutating `dossier` or `dossier.chart`.
 * Returns the original `dossier` reference when invalid, disallowed, duplicate, or at capacity.
 */
export function recordSecretDiscovered(
  dossier: PlayerDossier,
  secretId: string,
  allowedIds?: ReadonlySet<string> | readonly string[],
): PlayerDossier {
  if (!isSafeAtlasId(secretId)) return dossier;
  if (allowedIds !== undefined) {
    const allowed = 'has' in allowedIds ? allowedIds.has(secretId) : allowedIds.includes(secretId);
    if (!allowed) return dossier;
  }
  const current = readFieldAtlas(dossier.atlas);
  const secrets = current?.secrets ?? [];
  if (secrets.includes(secretId) || secrets.length >= MAX_ATLAS_SECRETS) return dossier;
  const atlas: FieldAtlasSave = {
    secrets: [...secrets, secretId],
    spottedPois: current?.spottedPois ?? [],
  };
  if (current?.scannedCount !== undefined) {
    atlas.scannedCount = current.scannedCount;
  }
  return { ...dossier, atlas };
}

/**
 * Purely record a spotted Field Atlas POI without mutating `dossier` or `dossier.chart`.
 * Returns the original `dossier` reference when invalid, duplicate, or at capacity.
 */
export function recordPoiSpotted(
  dossier: PlayerDossier,
  poiId: string,
): PlayerDossier {
  if (!isSafeAtlasId(poiId)) return dossier;
  const current = readFieldAtlas(dossier.atlas);
  const spottedPois = current?.spottedPois ?? [];
  if (spottedPois.includes(poiId) || spottedPois.length >= MAX_ATLAS_POIS) return dossier;
  const atlas: FieldAtlasSave = {
    secrets: current?.secrets ?? [],
    spottedPois: [...spottedPois, poiId],
  };
  if (current?.scannedCount !== undefined) {
    atlas.scannedCount = current.scannedCount;
  }
  return { ...dossier, atlas };
}

/**
 * Purely record a parkour course personal best (ms) only when strictly faster than existing PB.
 * Returns the original `dossier` reference on invalid input, cap overflow, or non-improvement.
 */
export function recordParkourBestMs(
  dossier: PlayerDossier,
  courseId: string,
  elapsedMs: number,
): PlayerDossier {
  if (!isSafeAtlasId(courseId)) return dossier;
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return dossier;
  }
  const current = readParkourBestMs(dossier.parkourBestMs) ?? {};
  const existing = hasOwn(current, courseId) ? current[courseId] : undefined;
  if (existing !== undefined && elapsedMs >= existing) return dossier;
  if (existing === undefined && Object.keys(current).length >= MAX_PARKOUR_COURSES) {
    return dossier;
  }
  return {
    ...dossier,
    parkourBestMs: { ...current, [courseId]: elapsedMs },
  };
}

