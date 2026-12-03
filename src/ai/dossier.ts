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

export interface PlayerDossier {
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
}

const STORAGE_KEY = 'laminar79_player_dossier_v1';

export function createDefaultDossier(): PlayerDossier {
  return {
    xp: 0,
    credits: 200,
    selectedTier: 'sol_drifter',
    unlockedTiers: ['sol_drifter'],
    upgrades: {
      governorStripped: false,
      counterRotatingRotor: false,
      harmonicCapacitor: false,
      vortexSculptor: false,
    },
    completedEncounters: [],
    rivalMoods: {
      velvet_shear: 'curious',
      studio_54b: 'curious',
      studio_54c: 'curious',
      grand_harmonic: 'curious',
      periapsis_79: 'curious',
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
    return {
      ...def,
      ...parsed,
      upgrades: { ...def.upgrades, ...(parsed.upgrades ?? {}) },
      rivalMoods: { ...def.rivalMoods, ...(parsed.rivalMoods ?? {}) },
      lastManeuvers: safeManeuvers,
      completedEncounters: safeCompleted,
      unlockedTiers:
        Array.isArray(parsed.unlockedTiers) && parsed.unlockedTiers.length > 0
          ? parsed.unlockedTiers
          : def.unlockedTiers,
    };
  } catch {
    return createDefaultDossier();
  }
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
  return [
    `tier:${dossier.selectedTier}`,
    `recent5:[${recent}]`,
    `breakL:${leftBiasPct}%`,
    `soars:${dossier.soarCount}`,
    `stalls:${dossier.stallCount}`,
    `aoaAgg:${dossier.avgAoAAggression.toFixed(2)}`,
    `honor(salutes:${dossier.salutesGiven},spared:${dossier.stalledRivalsSpared},cheap:${dossier.stalledRivalsStruck})`,
    `readPct:${dossier.readabilityPct}%`,
  ].join(' ');
}
