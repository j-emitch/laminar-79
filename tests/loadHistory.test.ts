import { expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { pressCrewSwitch } from '../src/cockpit/formationScope';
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

function render(scope: LoadScope, data: ReturnType<typeof instruments>, now: number,
  report?: readonly string[], bearing?: string) {
  const labels: string[] = [];
  const cursors: number[] = [];
  const projected: number[] = [];
  const samples: number[] = [];
  const readings: [string, number, number][] = [];
  let scaleY = 1;
  const ctx = new Proxy({
    scale(_x: number, y: number) { scaleY = y; },
    fillRect(x: number, y: number, width: number, height: number) {
      if (width === 10 && height === 36 && y === 146) {
        cursors.push(x + 5);
        projected.push(height * scaleY);
      }
    },
    lineTo(_x: number, y: number) { samples.push(y); },
    fillText(text: string, _x: number, y: number, width: number) {
      labels.push(text);
      if (/^(HULL|SEAT|PK) /.test(text)) readings.push([text, y, width]);
    },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
  scope.draw(ctx as unknown as CanvasRenderingContext2D, data, now, report, bearing);
  return { labels, cursors, projected, samples, readings };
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
      const { labels, cursors, projected } = render(scope, panel, now);
      expect(labels).toContain('PK ' + peak.toFixed(1) + 'g');
      expect(cursors).toHaveLength(1);
      expect(projected).toEqual([72]);
      const radio = render(scope, panel, now, undefined, 'VHF · CHORUS 135°');
      expect(radio.projected).toEqual(projected);
      expect(radio.cursors).toEqual(cursors);
      expect(radio.labels).toEqual(expect.arrayContaining([
        'VHF · CHORUS 135°', 'PK ' + peak.toFixed(1) + 'g', 'AFT 30m', 'ΔV 3.0',
      ]));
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

it('retains signed load through a solo push, tail check, unpaired report, join, dive and bearing', () => {
  const { sim, p } = launch();
  const scope = new LoadScope();
  const s = sim.step({});
  const f = p.flight!;
  const c = f.chorus!;
  c.range = Infinity;
  const read = (g: number, report?: readonly string[], bearing?: string) => {
    s.simTime += FIXED_DT;
    f.pilotG = g;
    recordLoad(p, s.simTime);
    const panel = instruments(s, p);
    scope.update(panel, s, 'calibration', false);
    const labels = render(scope, panel, s.simTime, report, bearing).labels;
    expect(labels.filter(t => t.startsWith('PK '))).toEqual(['PK -6.4g']);
    expect(labels).toContain('RSV 100%');
    return labels;
  };
  expect(read(-6.44)).toContain('SEAT -6.4g');
  expect(read(1)).toContain('SEAT 1.0g');
  pressCrewSwitch(f, s.simTime, 'U');
  expect(read(1)).toContain('NO TRACK');
  expect(read(1, ['HEADING 090°'])).toContain('HEADING 090°');
  c.range = 30;
  expect(read(1)).toEqual(expect.arrayContaining(['TAIL LIVE', 'AFT 30m', 'ΔV 3.0']));
  pressCrewSwitch(f, s.simTime, 'R');
  expect(read(1, undefined, 'VHF · CHORUS 135°')).toContain('VHF · CHORUS 135°');
  f.medium = 'submerged';
  f.depthM = 30;
  f.bottomClearanceM = 51;
  expect(read(1).join()).toMatch(/DEPTH 30m +BED 51m/);
  pressCrewSwitch(f, s.simTime, 'U');
  Object.assign(c, { range: 38.65, ahead: -37, right: 11 });
  const submerged = read(1);
  expect(submerged).toEqual(expect.arrayContaining(['TAIL LIVE', 'AFT 39m R11m']));
  expect(submerged).not.toContain('NO TRACK');
  expect(submerged.join()).toMatch(/DEPTH 30m +BED 51m/);
  c.range = Infinity;
  expect(read(1)).toContain('NO TRACK');
});

it('keeps both traces linear through extreme loads and separates distressed digits at cockpit distance', () => {
  const { sim, p } = launch();
  const s = sim.step({});
  const scope = new LoadScope();
  const f = p.flight!;
  const frame = (seat: number) => {
    s.simTime += FIXED_DT;
    f.hullG = seat * 1.1;
    f.pilotG = seat;
    recordLoad(p, s.simTime);
    const panel = instruments(s, p);
    scope.update(panel, s, 'grand_harmonic', false);
    return render(scope, panel, s.simTime);
  };
  frame(-19);
  frame(-10);
  frame(0);
  frame(17);
  const full = frame(25);
  expect(full.labels).toEqual(expect.arrayContaining(['PK +25.0g', '6s · ±30g']));
  expect(full.labels).toEqual(expect.arrayContaining(['AFT 30m', 'AT 0.0', 'ΔV 3.0', 'm/s']));
  expect(new Set(full.readings.map(row => row[1])).size).toBe(3);
  expect(Math.min(...full.readings.map(row => row[2]))).toBeGreaterThan(200);
  const compact = frame(1);
  expect(compact.labels).toEqual(expect.arrayContaining(['PK +25.0g', '×4']));
  for (const [plot, count, top] of [[full, 5, 70], [compact, 6, 146]] as const) {
    expect(Math.max(...plot.samples)).toBeLessThan(178);
    expect(Math.min(...plot.samples)).toBeGreaterThan(top + 4);
    const [deep, low, zero, high, peak] = plot.samples.slice(count);
    expect((deep - zero) / (low - zero)).toBeCloseTo(19 / 10);
    expect((peak - zero) / (high - zero)).toBeCloseTo(25 / 17);
    expect((plot.samples[0] - zero) / (deep - zero)).toBeCloseTo(1.1);
  }
});
