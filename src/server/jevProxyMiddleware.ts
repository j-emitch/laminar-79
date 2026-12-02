import type { IncomingMessage, ServerResponse } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import { loadEnv } from 'vite';

export interface JevProxyConfig {
  apiKey: string;
  apiUrl: string;
  model: string;
  sessionTokenBudget: number;
  timeoutMs: number;
  logDir: string;
}

interface SessionStats {
  totalCalls: number;
  liveJevCalls: number;
  fallbackCalls: number;
  budgetBlockedCalls: number;
  totalInputTokens: number;
  estimatedCostUsd: number;
  lastLatencyMs: number;
  p95LatencyMs: number;
  latencies: number[];
  lastError: string | null;
}

// TypeSafe Jev pricing: ~$0.042 per 1M input tokens, $0.00 output tokens
const COST_PER_INPUT_TOKEN = 0.042 / 1_000_000;

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

function estimateTokens(payload: unknown): number {
  const str = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return Math.ceil(str.length / 4);
}

function computeP95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return Math.round(sorted[idx]);
}

function appendDistillationLog(logDir: string, entry: Record<string, unknown>): void {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const file = path.join(logDir, 'distillation.jsonl');
    fs.appendFileSync(file, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Non-fatal logging failure
  }
}

export function createJevProxyPlugin(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), '');

  const config: JevProxyConfig = {
    apiKey: env.TYPESAFE_API_KEY || process.env.TYPESAFE_API_KEY || '',
    apiUrl: env.JEV_API_URL || process.env.JEV_API_URL || 'https://api.typesafe.ai/v1/systemone',
    model: env.JEV_MODEL || process.env.JEV_MODEL || 'jev-latest',
    sessionTokenBudget: Number(env.JEV_SESSION_TOKEN_BUDGET || 250_000),
    timeoutMs: Number(env.JEV_TIMEOUT_MS || 650),
    logDir: path.resolve(process.cwd(), '.jev-logs'),
  };

  const stats: SessionStats = {
    totalCalls: 0,
    liveJevCalls: 0,
    fallbackCalls: 0,
    budgetBlockedCalls: 0,
    totalInputTokens: 0,
    estimatedCostUsd: 0,
    lastLatencyMs: 0,
    p95LatencyMs: 0,
    latencies: [],
    lastError: null,
  };

  return {
    name: 'laminar-jev-proxy',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url) return next();

        if (req.url === '/api/jev-status' && req.method === 'GET') {
          sendJson(res, 200, {
            configured: Boolean(config.apiKey),
            model: config.model,
            tokenBudget: config.sessionTokenBudget,
            stats: {
              totalCalls: stats.totalCalls,
              liveJevCalls: stats.liveJevCalls,
              fallbackCalls: stats.fallbackCalls,
              budgetBlockedCalls: stats.budgetBlockedCalls,
              totalInputTokens: stats.totalInputTokens,
              estimatedCostUsd: stats.estimatedCostUsd,
              lastLatencyMs: stats.lastLatencyMs,
              p95LatencyMs: stats.p95LatencyMs,
              lastError: stats.lastError,
            },
          });
          return;
        }

        if (
          (req.url === '/api/jev-brain' || req.url === '/api/jev-weather') &&
          req.method === 'POST'
        ) {
          stats.totalCalls += 1;

          let body: Record<string, unknown>;
          try {
            body = await readJsonBody(req);
          } catch {
            sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
            return;
          }

          const state = body.state;
          const questions = body.questions;
          const meta = (body.meta as Record<string, unknown> | undefined) ?? {};

          if (!state || !questions || typeof questions !== 'object') {
            sendJson(res, 400, { ok: false, error: 'Missing state or questions' });
            return;
          }

          if (!config.apiKey) {
            stats.fallbackCalls += 1;
            sendJson(res, 200, {
              ok: false,
              mode: 'fallback_unconfigured',
              reason: 'TYPESAFE_API_KEY not configured in .env',
              stats: {
                totalInputTokens: stats.totalInputTokens,
                estimatedCostUsd: stats.estimatedCostUsd,
              },
            });
            return;
          }

          const estInputTokens = estimateTokens({ state, questions });
          if (stats.totalInputTokens + estInputTokens > config.sessionTokenBudget) {
            stats.budgetBlockedCalls += 1;
            stats.fallbackCalls += 1;
            sendJson(res, 200, {
              ok: false,
              mode: 'fallback_budget_exceeded',
              reason: 'Session Jev token budget reached',
              stats: {
                totalInputTokens: stats.totalInputTokens,
                estimatedCostUsd: stats.estimatedCostUsd,
              },
            });
            return;
          }

          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), config.timeoutMs);
          const t0 = performance.now();

          try {
            const upstream = await fetch(config.apiUrl, {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${config.apiKey}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                model: config.model,
                state,
                questions,
              }),
              signal: controller.signal,
            });

            clearTimeout(timer);
            const latencyMs = Math.round(performance.now() - t0);

            if (!upstream.ok) {
              const errText = await upstream.text().catch(() => '');
              stats.fallbackCalls += 1;
              stats.lastError = `HTTP ${upstream.status}: ${errText.slice(0, 160)}`;
              sendJson(res, 200, {
                ok: false,
                mode: 'fallback_http_error',
                latencyMs,
                error: stats.lastError,
              });
              return;
            }

            const data = (await upstream.json()) as {
              answers?: Record<string, unknown>;
              usage?: { input_tokens?: number; output_tokens?: number };
              model?: string;
            };

            const inputTokens = data.usage?.input_tokens ?? estInputTokens;
            stats.liveJevCalls += 1;
            stats.totalInputTokens += inputTokens;
            stats.estimatedCostUsd = stats.totalInputTokens * COST_PER_INPUT_TOKEN;
            stats.lastLatencyMs = latencyMs;
            stats.latencies.push(latencyMs);
            if (stats.latencies.length > 64) stats.latencies.shift();
            stats.p95LatencyMs = computeP95(stats.latencies);
            stats.lastError = null;

            appendDistillationLog(config.logDir, {
              ts: new Date().toISOString(),
              endpoint: req.url,
              meta,
              latencyMs,
              inputTokens,
              state,
              answers: data.answers ?? {},
            });

            sendJson(res, 200, {
              ok: true,
              mode: 'live_jev',
              model: data.model ?? config.model,
              latencyMs,
              inputTokens,
              answers: data.answers ?? {},
              stats: {
                totalCalls: stats.totalCalls,
                liveJevCalls: stats.liveJevCalls,
                totalInputTokens: stats.totalInputTokens,
                estimatedCostUsd: stats.estimatedCostUsd,
                p95LatencyMs: stats.p95LatencyMs,
              },
            });
          } catch (err) {
            clearTimeout(timer);
            const latencyMs = Math.round(performance.now() - t0);
            stats.fallbackCalls += 1;
            stats.lastError = err instanceof Error ? err.message : 'Network error';
            sendJson(res, 200, {
              ok: false,
              mode: 'fallback_timeout_or_network',
              latencyMs,
              error: stats.lastError,
            });
          }
          return;
        }

        next();
      });
    },
  };
}
