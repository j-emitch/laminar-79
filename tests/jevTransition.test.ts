import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { JevCortexClient } from '../src/ai/jevClient';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { FluidSimEngine } from '../src/sim/engine';

interface Reply {
  signal: AbortSignal;
  resolve: (body: unknown) => void;
  reject: (err: Error) => void;
}

const pending: Reply[] = [];
const success = {
  ok: true,
  answers: { mood_or_wing: { choice: 'obsessed' }, weather_event: { choice: 'thermal_bloom' } },
  stats: { liveJevCalls: 5, totalInputTokens: 1200, estimatedCostUsd: 0.25 },
};

function sortie(client: JevCortexClient) {
  const dossier = createDefaultDossier();
  const sim = new FluidSimEngine(1979);
  const enc = ENCOUNTERS.find(e => e.id === 'grand_harmonic')!;
  const rival = enc.rivals[0];
  const upgrades = dossier.upgrades;
  sim.initWorld({ ...enc, encounterId: enc.id, spawns: [
    { id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', upgrades,
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel },
    { id: rival.id, name: rival.name, isPlayer: false, tier: rival.tier, upgrades,
      pos: rival.spawnPos, vel: rival.spawnVel },
  ] });
  const tick = (simTime: number) => client.tick({
    simTime, player: sim.getPlayer()!, enemies: sim.getEnemies(), encounter: sim.encounter,
    dossier, beatBarIndex: 0, isInflectionTrigger: true,
    onRivalMoodShift: (id, mood) => { dossier.rivalMoods[id] = mood; },
    onWeatherDirective: dir => sim.flowField.applyWeatherDirective(dir),
  });
  tick(0);
  return { tick, dossier, sim };
}

describe('Jev encounter transitions', () => {
  let client: JevCortexClient;
  beforeEach(() => {
    client = new JevCortexClient();
    client.telemetry.configured = true;
    pending.length = 0;
    vi.useFakeTimers();
    // Headers arrive immediately. A body already being decoded may finish even after abort.
    vi.stubGlobal('fetch', async (_url: string, { signal }: RequestInit) => ({
      json: () => new Promise((resolve, reject) => pending.push({ signal: signal!, resolve, reject })),
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['success', 'proxy error', 'rejection'])('ignores a late %s after leaving the sortie', async kind => {
    const old = sortie(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveLength(2);
    client.resetForEncounter();
    for (const reply of pending) {
      if (kind === 'rejection') reply.reject(new Error('timeout'));
      else reply.resolve(kind === 'success' ? success : { ok: false, error: 'offline' });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(old.sim.flowField.weatherDirective.kind).toBe('calm');
    expect(old.dossier.rivalMoods.grand_harmonic).toBe('curious');
    expect(client.getPolicy()).toBeNull();
    expect(client.telemetry).toMatchObject({
      latestPolicy: null, lastError: null, lastWeatherDirective: 'calm', liveCalls: 0,
    });
    expect(pending.every(reply => reply.signal.aborted)).toBe(true);
  });

  it('restarts immediately and keeps the new requests busy when old ones finish', async () => {
    sortie(client);
    await vi.advanceTimersByTimeAsync(0);
    client.resetForEncounter();
    const fresh = sortie(client);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveLength(4);
    pending[0].resolve(success);
    pending[1].reject(new Error('aborted'));
    await vi.advanceTimersByTimeAsync(0);
    fresh.tick(10);
    await vi.advanceTimersByTimeAsync(0);
    expect(pending).toHaveLength(4);
    expect(fresh.dossier.predictionSamples).toBe(0);
    expect(client.getPolicy()?.source).toBe('local_utility');
    pending[2].resolve(success);
    pending[3].resolve(success);
    await vi.advanceTimersByTimeAsync(0);
    expect(fresh.dossier.rivalMoods.grand_harmonic).toBe('obsessed');
    expect(fresh.sim.flowField.weatherDirective.kind).toBe('thermal_bloom');
    expect(client.getPolicy()?.source).toBe('live_jev');
    fresh.tick(11);
    await vi.advanceTimersByTimeAsync(0);
    expect(fresh.dossier.predictionSamples).toBe(1);
    expect(pending).toHaveLength(6);
    pending[4].reject(new Error('network'));
    pending[5].reject(new Error('network'));
    await vi.advanceTimersByTimeAsync(0);
    expect(client.telemetry.lastError).toBe('network');
    expect(fresh.sim.flowField.weatherDirective.kind).toBe('shear_surge');
    client.resetForEncounter();
    expect(client.telemetry).toMatchObject({
      latestPolicy: null, lastWeatherDirective: 'calm', lastError: null, configured: true,
      mode: 'live_jev', liveCalls: 5, totalInputTokens: 1200, estimatedCostUsd: 0.25,
    });
  });
});
