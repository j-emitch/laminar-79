import { expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { instruments } from '../src/cockpit/flightInstruments';
import { loadHistory, recordLoad, SIZE } from '../src/cockpit/loadHistory';
import { LoadScope } from '../src/cockpit/loadScope';
import { ChorusFlight } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';

function launch() {
  const sim = new FluidSimEngine(1979);
  const enc = region('grand_harmonic');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
    id: 'player', name: 'P', isPlayer: true, tier: 'sol_drifter', upgrades: createDefaultDossier().upgrades,
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, autoTrim: true,
  }] });
  const p = sim.getPlayer()!;
  p.flight!.chorus = Object.assign(new ChorusFlight('practice', 'grand_harmonic'), {
    range: 30, ahead: -30, right: 8, relativeSpeed: 3,
  });
  return { sim, p };
}

function render(scope: LoadScope, data: ReturnType<typeof instruments>, now: number) {
  const labels: string[] = [];
  const cursors: number[] = [];
  const ctx = new Proxy({
    fillRect(x: number, y: number, width: number, height: number) {
      if (width === 10 && height === 36 && y === 146) cursors.push(x + 5);
    },
    fillText(text: string) { labels.push(text); },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
  scope.draw(ctx as unknown as CanvasRenderingContext2D, data, now);
  return { labels, cursors };
}

it('reports the true signed peak across render strides after a rapid inverted push and release', () => {
  const { sim, p } = launch();
  const readers = [1, 2, 3, 4, 6, 10, 12].map(stride => ({ stride, scope: new LoadScope() }));
  const seats: number[] = [];
  for (let i = 0; i < 307; i++) {
    const jet = i >= 48 && i < 80;
    const boost = i >= 126 && i < 161;
    const signals = sim.step({ player: {
      ...createEmptyRawKeys(), throttleMode: 'persistent', signature: jet, yawRight: jet,
      boost, throttleUp: boost, pitchDown: i >= 126 && i < 151,
    } });
    const now = signals.simTime;
    seats.push(p.flight!.pilotG);
    recordLoad(p, now);
    for (const { stride, scope } of readers) {
      if (i % stride && i !== 306) continue;
      const panel = instruments(signals, p);
      scope.update(panel, signals, 'grand_harmonic', false);
      if (i !== 306) continue;
      const peak = Math.min(...seats);
      expect(peak).toBeLessThan(-3);
      expect(peak).toBeLessThan(-Math.max(...seats));
      expect(scope.live.count).toBe(307);
      expect(scope.live.seat.slice(0, 307)).toEqual(Float64Array.from(seats));
      const { labels, cursors } = render(scope, panel, now);
      expect(labels).toContain('PK ' + peak.toFixed(1) + 'g');
      expect(cursors).toHaveLength(1);
      const age = (306 - seats.indexOf(peak)) * FIXED_DT;
      expect(cursors[0]).toBeCloseTo(496 - 252 * age / 6);
    }
  }
});

it('expires single-tick peaks on the six-second boundary and resets on an interrupted run', () => {
  const { sim, p } = launch();
  const s = sim.step({});
  const scope = new LoadScope();
  const sample = (tick: number, g = 1) => {
    s.simTime = tick * FIXED_DT;
    p.flight!.pilotG = g;
    recordLoad(p, s.simTime);
    recordLoad(p, s.simTime);
    if (tick % 10 === 0) scope.update(instruments(s, p), s, 'grand_harmonic', false);
  };
  const read = () => {
    const panel = instruments(s, p);
    scope.update(panel, s, 'grand_harmonic', false);
    return render(scope, panel, s.simTime).labels;
  };
  for (let t = 0; t < SIZE + 4; t++) sample(t, t === 4 ? -8.73 : t === 5 ? 8.64 : 1);
  expect(scope.live.count).toBe(SIZE);
  expect(read()).toContain('PK -8.7g');
  sample(SIZE + 4);
  expect(read()).toContain('PK +8.6g');
  sample(SIZE + 5);
  expect(read().join()).not.toContain('PK ');
  sample(SIZE + 6, -9);
  p.controls = { ...p.controls };
  expect(loadHistory(p.controls, p.flight)).toBeUndefined();
  sample(SIZE + 7);
  expect(read().join()).not.toContain('PK ');
  expect(scope.live.count).toBe(1);
  sample(SIZE + 8, -10);
  p.flight = { ...p.flight!, world: 'velvet_shear' };
  expect(loadHistory(p.controls, p.flight)).toBeUndefined();
  sample(SIZE + 9);
  expect(read().join()).not.toContain('PK ');
  sample(SIZE + 10, -10);
  sample(1);
  expect(read().join()).not.toContain('PK ');
  expect(scope.live.count).toBe(1);
});
