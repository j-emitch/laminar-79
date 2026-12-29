import type { WeatherDirective } from '../sim/flowField';
import { bodyAxes, clamp, vAddScaled, vDot, vLen, vSub } from '../sim/math';
import type { AircraftState, EncounterRuntimeState } from '../sim/types';
import {
  classifyPlayerManeuver,
  scorePredictionBrier,
  summarizeDossierForJev,
  type ManeuverToken,
  type PlayerDossier,
  type RivalMood,
} from './dossier';
import {
  LocalStudentModel,
  type CounterManeuver,
  type FireTimingMode,
  type JevContingencyPolicy,
} from './studentModel';

export interface JevTelemetrySnapshot {
  configured: boolean;
  mode: 'live_jev' | 'local_student_fallback';
  model: string;
  liveCalls: number;
  studentGateSaved: number;
  totalInputTokens: number;
  estimatedCostUsd: number;
  lastLatencyMs: number;
  p95LatencyMs: number;
  lastError: string | null;
  latestPolicy: JevContingencyPolicy | null;
  lastWeatherDirective: string;
}

interface PendingPrediction {
  verifyAtSimTime: number;
  predictedMove: ManeuverToken;
  confidence: number;
}

const VALID_MOVES: ManeuverToken[] = ['break_L', 'break_R', 'vertical', 'extend', 'wake_ride', 'soar'];
const VALID_COUNTERS: CounterManeuver[] = [
  'lead_pursuit',
  'lag_pursuit',
  'high_yoyo',
  'low_yoyo',
  'scissors',
  'wake_trap',
  'soar_loop',
  'energy_climb',
  'honor_standoff',
];
const VALID_MOODS: RivalMood[] = ['curious', 'respectful', 'obsessed', 'grudging_ally'];

function asChoice<T extends string>(ans: unknown, allowed: readonly T[], fallback: T): T {
  const val = (ans as { choice?: string; score?: string } | undefined)?.choice ??
    (ans as { score?: string } | undefined)?.score;
  if (typeof val === 'string' && (allowed as readonly string[]).includes(val)) {
    return val as T;
  }
  return fallback;
}

function asNoul(ans: unknown, fallback: number): number {
  const val = (ans as { noul?: number } | undefined)?.noul;
  return typeof val === 'number' && Number.isFinite(val) ? clamp(val, 0, 1) : fallback;
}

/**
 * TypeSafe Jev System One Async Cortex Client:
 * - Never blocks the 120Hz fluid simulation!
 * - Forward-extrapolates state by expected RTT (~0.35s) before calling Jev.
 * - Packs up to 10 parallel typed questions (contingency branches + calibrated noul + honor + mood)
 *   into ONE forward pass (output tokens FREE!).
 * - Supports squad fan-out (Studio 54-B & 54-C in one call) and Current Weather Director!
 */
export class JevCortexClient {
  public readonly student = new LocalStudentModel();
  public telemetry: JevTelemetrySnapshot = {
    configured: false,
    mode: 'local_student_fallback',
    model: 'jev-latest',
    liveCalls: 0,
    studentGateSaved: 0,
    totalInputTokens: 0,
    estimatedCostUsd: 0,
    lastLatencyMs: 0,
    p95LatencyMs: 0,
    lastError: null,
    latestPolicy: null,
    lastWeatherDirective: 'calm',
  };

  private brainRequest?: AbortController;
  private weatherRequest?: AbortController;
  private lastCallTime = -10;
  private lastWeatherCallTime = -10;
  private activePolicy: JevContingencyPolicy | null = null;
  private pendingPredictions: PendingPrediction[] = [];
  private statusChecked = false;

  public async checkServerStatus(): Promise<void> {
    if (this.statusChecked) return;
    this.statusChecked = true;
    if (globalThis.location?.protocol === 'file:') return;
    // jevProxyMiddleware runs only on Vite's dev server; skip probing in static dist/ builds.
    if (Boolean((import.meta as { env?: { PROD?: boolean } }).env?.PROD)) return;
    try {
      const res = await fetch('/api/jev-status');
      if (!res.ok) return;
      const data = (await res.json()) as {
        configured?: boolean;
        model?: string;
        stats?: {
          liveJevCalls?: number;
          totalInputTokens?: number;
          estimatedCostUsd?: number;
          lastLatencyMs?: number;
          p95LatencyMs?: number;
          lastError?: string | null;
        };
      };
      this.telemetry.configured = Boolean(data.configured);
      this.telemetry.mode = data.configured ? 'live_jev' : 'local_student_fallback';
      if (data.model) this.telemetry.model = data.model;
      if (data.stats) {
        this.telemetry.liveCalls = data.stats.liveJevCalls ?? 0;
        this.telemetry.totalInputTokens = data.stats.totalInputTokens ?? 0;
        this.telemetry.estimatedCostUsd = data.stats.estimatedCostUsd ?? 0;
        this.telemetry.lastLatencyMs = data.stats.lastLatencyMs ?? 0;
        this.telemetry.p95LatencyMs = data.stats.p95LatencyMs ?? 0;
        this.telemetry.lastError = data.stats.lastError ?? null;
      }
    } catch {
      this.telemetry.configured = false;
      this.telemetry.mode = 'local_student_fallback';
    }
  }

  public getPolicy(): JevContingencyPolicy | null {
    return this.activePolicy;
  }

  public resetForEncounter(): void {
    // A response body may already be decoding. Only the controller still owned
    // by this client may apply a result or release its request slot.
    this.brainRequest?.abort();
    this.weatherRequest?.abort();
    this.brainRequest = undefined;
    this.weatherRequest = undefined;
    this.lastCallTime = -10;
    this.lastWeatherCallTime = -10;
    this.activePolicy = null;
    this.pendingPredictions = [];
    this.telemetry.latestPolicy = null;
    this.telemetry.lastWeatherDirective = 'calm';
    this.telemetry.lastError = null;
  }

  /**
   * Called gently from the outer frame loop (never blocks 120Hz physics!).
   * Verifies past Brier readability predictions and dispatches async Jev contingency requests
   * on cadence (~2.2s) or sharp tactical inflection triggers.
   */
  public tick(params: {
    simTime: number;
    player: AircraftState;
    enemies: AircraftState[];
    encounter: EncounterRuntimeState;
    dossier: PlayerDossier;
    beatBarIndex: number;
    isInflectionTrigger: boolean;
    onWeatherDirective?: (dir: WeatherDirective) => void;
    onRivalMoodShift?: (rivalId: string, mood: RivalMood) => void;
  }): void {
    const {
      simTime,
      player,
      enemies,
      encounter,
      dossier,
      beatBarIndex,
      isInflectionTrigger,
      onWeatherDirective,
      onRivalMoodShift,
    } = params;

    const aliveEnemies = enemies.filter((e) => !e.decohered);
    if (aliveEnemies.length === 0) return;

    // 1. Score any matured Brier readability predictions against actual player behavior
    const actualNow = classifyPlayerManeuver(player);
    for (let i = this.pendingPredictions.length - 1; i >= 0; i--) {
      const pred = this.pendingPredictions[i];
      if (simTime >= pred.verifyAtSimTime) {
        scorePredictionBrier(dossier, pred.predictedMove, actualNow, pred.confidence);
        this.pendingPredictions.splice(i, 1);
      }
    }

    const leadEnemy = aliveEnemies[0];
    const distMeters = vLen(vSub(player.pos, leadEnemy.pos));
    const energyDelta = leadEnemy.aero.specificEnergy - player.aero.specificEnergy;
    const nearShear = player.flowSample.shearProximity > 0.35;

    const stateKey = this.student.quantizeStateKey({
      rivalId: leadEnemy.id,
      distMeters,
      energyDelta,
      playerStalled: player.aero.isStalled,
      nearShear,
      playerMove: actualNow,
    });

    // Ensure we always have an immediate local policy on tick 0
    if (!this.activePolicy) {
      this.activePolicy = this.student.predictLocal({
        rivalId: leadEnemy.id,
        simTime,
        distMeters,
        energyDelta,
        playerStalled: player.aero.isStalled,
        nearShear,
        dossier,
        honorScore: encounter.honorScore,
      });
      this.telemetry.latestPolicy = this.activePolicy;
    }

    // Cadence & debounce: >= 0.75s on inflection trigger, >= 2.4s routine cadence
    const minInterval = isInflectionTrigger ? 0.75 : 2.4;
    if (simTime - this.lastCallTime >= minInterval && !this.brainRequest) {
      this.lastCallTime = simTime;

      // Check local student Novelty Gate first (saves 50-70% API calls on familiar states!)
      const gated = this.student.tryNoveltyGate(stateKey, simTime, isInflectionTrigger);
      if (gated) {
        this.activePolicy = gated;
        this.telemetry.latestPolicy = gated;
        this.telemetry.studentGateSaved = this.student.noveltyGateHits;
      } else if (!this.telemetry.configured) {
        // Clean local calibrated utility cortex when no API key is configured
        const localPol = this.student.predictLocal({
          rivalId: leadEnemy.id,
          simTime,
          distMeters,
          energyDelta,
          playerStalled: player.aero.isStalled,
          nearShear,
          dossier,
          honorScore: encounter.honorScore,
        });
        this.activePolicy = localPol;
        this.telemetry.latestPolicy = localPol;
        this.queuePredictionCheck(simTime, localPol);
      } else {
        // Dispatch live async Jev System One Contingency Fan-Out call!
        void this.dispatchLiveJevBrain({
          simTime,
          stateKey,
          player,
          aliveEnemies,
          encounter,
          dossier,
          beatBarIndex,
          onRivalMoodShift,
        });
      }
    }

    // 2. Current Weather Director (Act 3 Finale / Skylab): conducts the sky every ~10s!
    if (
      encounter.skylabActive &&
      onWeatherDirective &&
      simTime - this.lastWeatherCallTime >= 10.0 &&
      !this.weatherRequest
    ) {
      this.lastWeatherCallTime = simTime;
      void this.dispatchWeatherDirector(simTime, player, dossier, onWeatherDirective);
    }
  }

  private queuePredictionCheck(simTime: number, policy: JevContingencyPolicy): void {
    if (this.pendingPredictions.length >= 6) return;
    this.pendingPredictions.push({
      verifyAtSimTime: simTime + 1.4,
      predictedMove: policy.playerNextMove,
      confidence: clamp(0.55 + policy.pPlayerReverses * 0.3, 0.55, 0.88),
    });
  }

  private buildSemanticState(
    player: AircraftState,
    aliveEnemies: AircraftState[],
    encounter: EncounterRuntimeState,
    dossier: PlayerDossier,
    beatBarIndex: number
  ): string {
    // Forward-extrapolate positions by expected ~0.35s RTT using simulation velocity!
    const leadRtt = clamp((this.telemetry.lastLatencyMs || 320) / 1000, 0.18, 0.5);
    const pFuture = vAddScaled(player.pos, player.vel, leadRtt);
    const pAxes = bodyAxes(player.quat);

    const enemySummaries = aliveEnemies
      .map((e) => {
        const eFuture = vAddScaled(e.pos, e.vel, leadRtt);
        const rel = vSub(pFuture, eFuture);
        const dist = Math.round(vLen(rel));
        const eAxes = bodyAxes(e.quat);
        const noseAspect = vDot(eAxes.forward, rel) / Math.max(1, dist);
        const bearing = noseAspect > 0.6 ? '12_oclock' : noseAspect < -0.5 ? '6_oclock' : 'abeam';
        const dE = Math.round(e.aero.specificEnergy - player.aero.specificEnergy);
        return `${e.id}(tier:${e.tier},dist:${dist}m,bearing:${bearing},dEnergy:${dE}m,harm:${Math.round(
          e.harmony
        )},stallM:${e.aero.stallMargin.toFixed(2)})`;
      })
      .join('; ');

    const playerAspectToLead = (() => {
      const rel = vSub(aliveEnemies[0].pos, player.pos);
      const d = Math.max(1, vLen(rel));
      return (vDot(pAxes.forward, rel) / d).toFixed(2);
    })();

    const ctxTokens: string[] = [];
    if ((player.aero.slingshotPulse ?? 0) > 0.15 || (player.aero.gravityWellPull ?? 0) > 0.35) {
      ctxTokens.push('gravity_well_periapsis');
    }
    if ((player.aero.venturiBoost ?? player.flowSample.venturiBoost ?? 0) > 0.18) {
      ctxTokens.push('canyon_venturi');
    }
    if ((player.aero.ridgeLift ?? player.flowSample.ridgeLift ?? 0) > 1.8) {
      ctxTokens.push('ridge_lift');
    }
    if ((player.aero.groundEffectFactor ?? 0) > 0.22 || (player.aero.agl ?? player.pos.y) < 22) {
      ctxTokens.push('ground_effect');
    }
    if (player.flowSample.shearProximity > 0.45) {
      ctxTokens.push('on_disco_shear_floor');
    } else if (player.flowSample.wakeUpwash > 3) {
      ctxTokens.push('riding_outboard_upwash');
    } else if (player.flowSample.wakeCoreHazard > 0.3) {
      ctxTokens.push('inside_vortex_core');
    } else if (player.flowSample.thermalUpdraft > 4) {
      ctxTokens.push('in_thermal_column');
    }
    const fieldCtx = ctxTokens.length > 0 ? ctxTokens.join('+') : 'open_stratosphere';

    return [
      `DUEL:${encounter.encounterId} bar:${beatBarIndex} honor:${Math.round(encounter.honorScore)}/100`,
      `PLAYER(spd:${Math.round(player.aero.airspeed)}m/s,alt:${Math.round(
        player.pos.y
      )}m,agl:${Math.round(player.aero.agl ?? player.pos.y)}m,g:${(
        player.aero.localG ?? 1
      ).toFixed(2)},aoa:${((player.aero.alpha * 180) / Math.PI).toFixed(
        1
      )}deg,stallM:${player.aero.stallMargin.toFixed(2)},stalled:${
        player.aero.isStalled
      },harm:${Math.round(player.harmony)},noseToRival:${playerAspectToLead},ctx:${fieldCtx})`,
      `RIVALS:[${enemySummaries}]`,
      `DOSSIER:${summarizeDossierForJev(dossier)}`,
    ].join(' | ');
  }

  private async dispatchLiveJevBrain(params: {
    simTime: number;
    stateKey: string;
    player: AircraftState;
    aliveEnemies: AircraftState[];
    encounter: EncounterRuntimeState;
    dossier: PlayerDossier;
    beatBarIndex: number;
    onRivalMoodShift?: (rivalId: string, mood: RivalMood) => void;
  }): Promise<void> {
    const { simTime, stateKey, player, aliveEnemies, encounter, dossier, beatBarIndex, onRivalMoodShift } =
      params;
    const lead = aliveEnemies[0];
    const isSquad = aliveEnemies.length > 1;

    const state = this.buildSemanticState(player, aliveEnemies, encounter, dossier, beatBarIndex);

    // Up to 10 frozen, terse parallel questions (output tokens FREE!)
    const questions: Record<string, Record<string, unknown>> = {
      player_next_move: {
        type: 'choice',
        options: VALID_MOVES,
        instructions: 'Predict player aerodynamic move in next 1.5s from state and dossier.',
      },
      p_player_reverses: {
        type: 'noul',
        instructions: 'Will player reverse turn direction within 1.5s?',
      },
      counter_if_break_L: {
        type: 'choice',
        options: ['lag_pursuit', 'high_yoyo', 'wake_trap', 'soar_loop', 'scissors', 'honor_standoff'],
        instructions: 'Best honorable counter if player breaks left (honor_standoff if stalled & honor>=40).',
      },
      counter_if_break_R: {
        type: 'choice',
        options: ['lag_pursuit', 'high_yoyo', 'wake_trap', 'soar_loop', 'scissors', 'honor_standoff'],
        instructions: 'Best honorable counter if player breaks right.',
      },
      counter_if_vertical: {
        type: 'choice',
        options: ['high_yoyo', 'low_yoyo', 'energy_climb', 'soar_loop', 'honor_standoff'],
        instructions: 'Best counter if player pitches vertical.',
      },
      p_feint_bites: {
        type: 'noul',
        instructions: 'Will player bite on an aerodynamic feint or wake trap?',
      },
      fire_timing: {
        type: 'choice',
        options: ['on_beat', 'syncopate', 'hold'],
        instructions: 'Disc/lock rhythm: syncopate if player reads beat; hold if player is stalled honorably.',
      },
      threat: {
        type: 'score',
        criteria: ['1', '2', '3', '4', '5'],
        instructions: 'Rate player Flow threat level 1 (novice) to 5 (transcendent).',
      },
      honor_rating: {
        type: 'score',
        criteria: ['dishonorable', 'reckless', 'neutral', 'disciplined', 'honorable', 'laminar_master'],
        instructions: 'Judge player aerial honor from exchange and ledger.',
      },
      mood_or_wing: isSquad
        ? {
            type: 'choice',
            options: ['wake_trap', 'lag_pursuit', 'high_yoyo', 'soar_loop'],
            instructions: 'Coordinated maneuver for wingman 2 to box player in cross-shear.',
          }
        : {
            type: 'choice',
            options: VALID_MOODS,
            instructions: 'Rival psychological stance toward player.',
          },
    };

    const ctrl = new AbortController();
    this.brainRequest = ctrl;
    const timeoutId = setTimeout(() => ctrl.abort(), 950);
    try {
      const res = await fetch('/api/jev-brain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state,
          questions,
          meta: { encounterId: encounter.encounterId, simTime: Number(simTime.toFixed(2)) },
        }),
        signal: ctrl.signal,
      });

      if (this.brainRequest !== ctrl) return;
      const data = (await res.json()) as {
        ok?: boolean;
        mode?: string;
        latencyMs?: number;
        answers?: Record<string, unknown>;
        error?: string;
        stats?: {
          liveJevCalls?: number;
          totalInputTokens?: number;
          estimatedCostUsd?: number;
          p95LatencyMs?: number;
        };
      };

      if (this.brainRequest !== ctrl) return;
      if (data.ok && data.answers) {
        const a = data.answers;
        const fallback = this.student.predictLocal({
          rivalId: lead.id,
          simTime,
          distMeters: vLen(vSub(player.pos, lead.pos)),
          energyDelta: lead.aero.specificEnergy - player.aero.specificEnergy,
          playerStalled: player.aero.isStalled,
          nearShear: player.flowSample.shearProximity > 0.35,
          dossier,
          honorScore: encounter.honorScore,
        });

        const threatStr = asChoice(a.threat, ['1', '2', '3', '4', '5'] as const, String(fallback.threat) as '3');
        const mood = isSquad
          ? fallback.moodShift
          : asChoice(a.mood_or_wing, VALID_MOODS, fallback.moodShift);
        const wingRole = isSquad
          ? asChoice(a.mood_or_wing, VALID_COUNTERS, 'wake_trap')
          : undefined;

        const policy: JevContingencyPolicy = {
          issuedAtSimTime: simTime,
          source: 'live_jev',
          playerNextMove: asChoice(a.player_next_move, VALID_MOVES, fallback.playerNextMove),
          pPlayerReverses: asNoul(a.p_player_reverses, fallback.pPlayerReverses),
          counterIfBreakL: asChoice(a.counter_if_break_L, VALID_COUNTERS, fallback.counterIfBreakL),
          counterIfBreakR: asChoice(a.counter_if_break_R, VALID_COUNTERS, fallback.counterIfBreakR),
          counterIfVertical: asChoice(a.counter_if_vertical, VALID_COUNTERS, fallback.counterIfVertical),
          pFeintBites: asNoul(a.p_feint_bites, fallback.pFeintBites),
          fireTiming: asChoice(a.fire_timing, ['on_beat', 'syncopate', 'hold'] as const, fallback.fireTiming),
          threat: Number(threatStr) || fallback.threat,
          honorRating: asChoice(
            a.honor_rating,
            ['dishonorable', 'reckless', 'neutral', 'disciplined', 'honorable', 'laminar_master'] as const,
            'disciplined'
          ),
          moodShift: mood,
          squadRoleB: asChoice(a.counter_if_break_L, VALID_COUNTERS, 'lag_pursuit'),
          squadRoleC: wingRole ?? 'wake_trap',
        };

        this.activePolicy = policy;
        this.student.learnFromJev(stateKey, policy, simTime);
        this.queuePredictionCheck(simTime, policy);

        this.telemetry.mode = 'live_jev';
        this.telemetry.lastLatencyMs = data.latencyMs ?? 0;
        this.telemetry.lastError = null;
        this.telemetry.latestPolicy = policy;
        if (data.stats) {
          this.telemetry.liveCalls = data.stats.liveJevCalls ?? this.telemetry.liveCalls + 1;
          this.telemetry.totalInputTokens = data.stats.totalInputTokens ?? this.telemetry.totalInputTokens;
          this.telemetry.estimatedCostUsd = data.stats.estimatedCostUsd ?? this.telemetry.estimatedCostUsd;
          this.telemetry.p95LatencyMs = data.stats.p95LatencyMs ?? this.telemetry.p95LatencyMs;
        }
        onRivalMoodShift?.(lead.id, mood);
      } else {
        this.telemetry.lastError = data.error ?? data.mode ?? 'fallback';
      }
    } catch (err) {
      if (this.brainRequest !== ctrl) return;
      this.telemetry.lastError = err instanceof Error ? err.message : 'proxy_error';
    } finally {
      clearTimeout(timeoutId);
      if (this.brainRequest === ctrl) this.brainRequest = undefined;
    }
  }

  private async dispatchWeatherDirector(
    simTime: number,
    player: AircraftState,
    dossier: PlayerDossier,
    onWeatherDirective: (dir: WeatherDirective) => void
  ): Promise<void> {
    const applyDir = (kind: WeatherDirective['kind'], intensity: number) => {
      const dir: WeatherDirective = {
        kind,
        intensity,
        targetX: player.pos.x + player.vel.x * 2.5,
        targetY: clamp(player.pos.y, 140, 480),
        targetZ: player.pos.z + player.vel.z * 2.5,
        expiresAt: simTime + 9.5,
      };
      this.telemetry.lastWeatherDirective = `${kind} (${Math.round(intensity * 100)}%)`;
      onWeatherDirective(dir);
    };

    if (!this.telemetry.configured) {
      const cycle: WeatherDirective['kind'][] = ['shear_surge', 'vortex_street', 'thermal_bloom'];
      const pick = cycle[Math.floor(simTime / 10) % cycle.length];
      applyDir(pick, 0.72);
      return;
    }

    const ctrl = new AbortController();
    this.weatherRequest = ctrl;
    const timeoutId = setTimeout(() => ctrl.abort(), 950);
    try {
      const res = await fetch('/api/jev-weather', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: `WEATHER_DIRECTOR alt:${Math.round(player.pos.y)}m spd:${Math.round(
            player.aero.airspeed
          )}m/s ${summarizeDossierForJev(dossier)}`,
          questions: {
            weather_event: {
              type: 'choice',
              options: ['calm', 'shear_surge', 'thermal_bloom', 'vortex_street'],
              instructions: 'Choose atmospheric Current event to test player aerodynamic weakness.',
            },
            intensity: {
              type: 'noul',
              instructions: 'How intense should this atmospheric shift be (0..1)?',
            },
          },
          meta: { role: 'weather_director', simTime },
        }),
        signal: ctrl.signal,
      });
      if (this.weatherRequest !== ctrl) return;
      const data = (await res.json()) as { ok?: boolean; answers?: Record<string, unknown> };
      if (this.weatherRequest !== ctrl) return;
      if (data.ok && data.answers) {
        const kind = asChoice(
          data.answers.weather_event,
          ['calm', 'shear_surge', 'thermal_bloom', 'vortex_street'] as const,
          'shear_surge'
        );
        const intensity = asNoul(data.answers.intensity, 0.7);
        applyDir(kind, intensity);
      } else {
        applyDir('vortex_street', 0.65);
      }
    } catch {
      if (this.weatherRequest === ctrl) applyDir('shear_surge', 0.65);
    } finally {
      clearTimeout(timeoutId);
      if (this.weatherRequest === ctrl) this.weatherRequest = undefined;
    }
  }
}
