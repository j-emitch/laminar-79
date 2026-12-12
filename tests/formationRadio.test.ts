import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { CockpitCrtDisplay, setGlobalCrtTacticalContext } from '../src/cockpit/crtDisplay';
import { ChorusFlight, measureFormation, wingSpawn } from '../src/sim/chorus';
import { type CraftSpawnConfig, FluidSimEngine } from '../src/sim/engine';
import { flightOf } from '../src/sim/flightMastery';

afterEach(() => {
  vi.unstubAllGlobals();
  setGlobalCrtTacticalContext(null);
});

it('keeps the flown live position, load trace and recovery after a stale VHF report', () => {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  const spawn: CraftSpawnConfig = {
    id: 'player', name: 'P', isPlayer: true, tier: 'sol_drifter', upgrades: createDefaultDossier().upgrades,
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, autoTrim: true,
  };
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [spawn, wingSpawn(spawn, 'grand_harmonic')] });
  const p = sim.getPlayer()!;
  const wing = sim.aircraft[1];
  const c = flightOf(p).chorus = new ChorusFlight('practice', 'grand_harmonic');
  const labels: string[] = [];
  const path: number[] = [];
  const heads: number[] = [];
  const gradient = () => ({ addColorStop() {} });
  const ctx = new Proxy({
    createLinearGradient: gradient, createRadialGradient: gradient,
    fillText(text: string) { labels.push(text); },
    lineTo(x: number) { path.push(x); },
    fillRect(x: number, y: number, w: number, h: number) {
      if (x === 487 && w === 16 && h === 14) heads.push(y + 7);
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  const crt = new CockpitCrtDisplay();
  setGlobalCrtTacticalContext({
    landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
    windVec: { x: 0, y: 0, z: 0 }, report: ['AFT 32m · OUT 99'], bearing: 'VHF · CHORUS 090°',
  });
  const frame = () => {
    const signals = sim.step({});
    measureFormation(c, p, wing);
    labels.length = path.length = 0;
    crt.update(p, signals.beatPhase, 0.04, signals);
  };
  for (let i = 0; i < 60; i++) frame();
  expect(labels).toContain('VHF · CHORUS 090°');
  expect(labels).not.toContain('AFT 32m · OUT 99');
  expect(labels).not.toContain('VHF 243 · R TO REPEAT');
  expect(path.filter(x => x > 452).length).toBeGreaterThan(10);
  wing.pos.y -= 15;
  frame();
  expect(labels.join(' ')).toContain('↓' + Math.round(Math.abs(c.above)) + 'm');
  const signals = sim.step({});
  flightOf(p).pilotG = -6;
  labels.length = 0;
  crt.update(p, signals.beatPhase, 1 / 120, signals);
  expect(labels.join(' ')).not.toContain('VHF');
  expect(labels.join(' ')).toContain('−G');
  setGlobalCrtTacticalContext(null);
  const signedFrame = (g: number, time: number) => {
    flightOf(p).pilotG = g;
    signals.simTime = time;
    labels.length = 0;
    crt.update(p, signals.beatPhase, 0.04, signals);
  };
  const t = signals.simTime;
  signedFrame(-5.3, t + 0.08);
  signedFrame(1, t + 0.16);
  expect(heads.at(-2)).toBeCloseTo(124 + 5.3 * 3.25);
  expect(heads.at(-1)).toBeCloseTo(169 - 1.4);
  expect(labels).toContain('PK -5.3g');
  expect(labels).toContain('SEAT 1.0g');
  signedFrame(9.3, t + 0.24);
  signedFrame(1, t + 0.32);
  expect(labels).toContain('PK +9.3g');
  for (let i = 5; i <= 80; i++) signedFrame(1, t + i * 0.08);
  expect(labels.join()).not.toContain('PK ');
  crt.texture.dispose();
});
