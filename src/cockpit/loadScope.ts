import { seatIfHeld } from './loadForecast';
import { LESSONS } from '../sim/flightJudge';
import { nextQualification } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import type { SimSignals } from '../sim/types';
import { routeAction, routeLabel, timedAction, type Instruments } from './flightInstruments';

const SPAN = 6;
const SIZE = SPAN * 30 + 1;
const G_GRID = [-15, -10, -5, 0, 5, 10, 15] as const;

class Trace {
  readonly time = new Float64Array(SIZE);
  readonly hull = new Float32Array(SIZE);
  readonly seat = new Float32Array(SIZE);
  count = 0;
  head = 0;

  push(time: number, hull: number, seat: number) {
    this.time[this.head] = time;
    this.hull[this.head] = hull;
    this.seat[this.head] = seat;
    this.head = (this.head + 1) % SIZE;
    this.count = Math.min(SIZE, this.count + 1);
  }
}

// Local visual comparison only. A pass must traverse the producer's load, release and
// exit phases in order, then settle. Never award a rating or infer a pass from boost.
export class LoadScope {
  readonly live = new Trace();
  private readonly references = new Map<string, Trace>();
  private readonly scores = new Map<string, number>();
  private region = '';
  private last = -Infinity;
  private lastSample = -Infinity;
  private phase: Instruments['carve'] = 'ready';
  private entry = -Infinity;
  private stable = -1;
  private peak = 0;
  private qualifications = 0;
  private run?: Instruments['run'];
  private cleanPractice = false;
  private previous: Instruments['carve'] = 'ready';

  get best() { return this.references.get(this.region); }

  update(data: Instruments, signals: SimSignals, region: string, unsafe: boolean, steady = true) {
    const now = signals.simTime;
    const count = data.flight?.chart.qualifications.length ?? 0;
    // The judge announces a clean replay without changing the chart. Take
    // one sample of that transition, never the subsequent seconds of cruise.
    const clean = data.flight?.cue.startsWith('PRACTICE · CLEAN ') ?? false;
    if (region !== this.region || data.run !== this.run || now < this.last || now - this.last > 0.5) {
      // A retry abandons this run, but keeps prior completed comparisons.
      this.run = data.run;
      this.cleanPractice = clean;
      this.region = region;
      this.qualifications = count;
      this.lastSample = -Infinity;
      this.live.count = 0;
      this.phase = this.previous = 'ready';
      this.entry = -Infinity;
    } else if (now === this.last) return;
    this.last = now;
    if (now - this.lastSample >= 1 / 30 - 1e-6) {
      this.live.push(now, data.hull, data.seat);
      this.lastSample = now;
    }
    const earned = count === this.qualifications + 1;
    const replay = clean && !this.cleanPractice;
    this.cleanPractice = clean;
    this.qualifications = count;
    const edge = data.carve !== this.previous;
    this.previous = data.carve;
    if (unsafe || data.hazard || signals.recentGlocEnter || signals.recentTerrainScrape ||
        signals.recentWaterSplash || (signals.playerBlackout ?? 0) > 0.05 ||
        signals.recentGlocWakeUp || (data.flight?.transit ?? 0) > 0) {
      this.phase = 'ready';
      return;
    }
    // A newly validated qualification is also a clean completion. A breach or a
    // binary flyby need not use a carve. Never count an existing chart on load.
    if ((earned || replay) && this.live.count > 1) {
      // Anchor ridge timing to the measured load, never to an arbitrary
      // six-second window ending at qualification. A short first run would
      // otherwise have several empty seconds at the start of its replay.
      const first = this.live.time[(this.live.head + SIZE - this.live.count) % SIZE];
      const ridge = data.flight?.world === LESSONS.ridge.world;
      this.capture(ridge && this.entry >= first ? this.entry : first, region);
      this.phase = 'ready';
      return;
    }
    if (edge && data.carve === 'loaded') {
      this.entry = now;
      this.phase = 'loaded';
      this.stable = -1;
      this.peak = 0;
    }
    if (this.phase === 'ready') return;
    if (now - this.entry > SPAN) {
      this.phase = 'ready';
      return;
    }
    this.peak = Math.max(this.peak, Math.abs(data.seat - 1));
    if (this.phase === 'loaded' && data.carve === 'released') this.phase = 'released';
    if (this.phase === 'released' && data.carve === 'exit') this.phase = 'exit';
    if (this.phase !== 'exit') {
      if (data.carve !== this.phase) this.phase = 'ready';
      return;
    }
    if (!steady || Math.abs(data.hull - 1) > 0.65 || Math.abs(data.seat - 1) > 0.65) {
      this.stable = -1;
      return;
    }
    if (this.stable < 0) this.stable = now;
    if (now - this.stable < 0.75) return;
    this.phase = 'ready';
    // In a lesson world a settled carve is only part of the line. Y can
    // return to straight flight mid-exit without completing the maneuver.
    const flight = data.flight;
    const pending = flight && nextQualification(flight.chart);
    if (flight?.cue || (flight && pending && LESSONS[pending].world === flight.world)) return;
    this.capture(this.entry, region);
  }

  private capture(start: number, region: string) {
    // Lowest peak transmitted load among clean exits wins. Keep one per world and tier.
    const ref = new Trace();
    let peak = start === this.entry ? this.peak : 0;
    for (let j = this.live.count; j > 0; j--) {
      const i = (this.live.head + SIZE - j) % SIZE;
      const t = this.live.time[i] - start;
      if (t >= -0.35) {
        ref.push(t, this.live.hull[i], this.live.seat[i]);
        peak = Math.max(peak, Math.abs(this.live.seat[i] - 1));
      }
    }
    if (ref.count < 2 || peak >= (this.scores.get(region) ?? Infinity)) return;
    this.references.set(region, ref);
    this.scores.set(region, peak);
  }

  draw(ctx: CanvasRenderingContext2D, data: Instruments, now: number, report?: readonly string[]) {
    const { flight, hull, seat, reserve, rating } = data;
    const gold = '#ffcf65', cyan = '#54ffeb', white = '#f1ffff', red = '#ff5890';
    const emerald = '#58ffae', amber = '#ff9f1c';
    const steadiness = clamp(data.motorSteadiness ?? 1, 0, 1);
    const unsteady = steadiness < 0.92;
    const pulse = 0.5 + 0.5 * Math.sin(now * 10);
    const label = (s: string, x: number, y: number, size: number, color: string, width = 472) => {
      ctx.font = 'bold ' + size + 'px monospace';
      ctx.fillStyle = color;
      ctx.fillText(s, x, y, width);
    };
    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#03131b';
    ctx.fillRect(0, 23, 512, 297);
    label('HULL ' + hull.toFixed(1) + 'g', 16, 64, 28, gold, 232);
    label('SEAT ' + seat.toFixed(1) + 'g', 267, 64, 28, data.overload ? red : cyan, 229);

    const y = (g: number) => 124 - clamp(g, -16, 16) * 3.25;
    // Translucent safe physiological envelope (-2.6g .. +7.5g)
    const ySafeTop = y(7.5);
    const ySafeBot = y(-2.6);
    ctx.fillStyle = data.agsmActive ? 'rgba(88, 255, 174, 0.08)' : 'rgba(84, 255, 235, 0.045)';
    ctx.fillRect(16, ySafeTop, 480, ySafeBot - ySafeTop);
    if (data.agsmActive) {
      // Active AGSM raises effective tolerance visually along the +7.5g rail
      ctx.fillStyle = 'rgba(88, 255, 174, 0.55)';
      ctx.fillRect(16, ySafeTop - 1, 480, 2);
    }

    for (let gi = 0; gi < G_GRID.length; gi++) {
      const g = G_GRID[gi];
      ctx.fillStyle = g === 0 ? '#377078' : '#16343f';
      ctx.fillRect(16, y(g), 480, 2);
    }
    for (let i = 0; i <= SPAN; i++) ctx.fillRect(16 + i * 80, 70, 2, 108);

    // Subtle scope warning border when pilot motorSteadiness drops (post-G-LOC tremor / fatigue)
    if (unsteady) {
      ctx.strokeStyle = steadiness < 0.65
        ? `rgba(255, 88, 144, ${(0.45 + pulse * 0.4).toFixed(2)})`
        : `rgba(255, 159, 28, ${(0.35 + pulse * 0.35).toFixed(2)})`;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(16, 70, 480, 108);
    }

    const plot = (trace: Trace, values: Float32Array, origin: number, color: string, width: number) => {
      ctx.beginPath();
      ctx.lineWidth = width;
      ctx.lineJoin = 'round';
      ctx.strokeStyle = color;
      for (let j = trace.count; j > 0; j--) {
        const i = (trace.head + SIZE - j) % SIZE;
        const x = 16 + (trace.time[i] - origin) * 80;
        if (x >= 16 && x <= 497) ctx.lineTo(x, y(values[i]));
      }
      ctx.stroke();
    };
    plot(this.live, this.live.hull, now - SPAN, gold, 8);
    plot(
      this.live,
      this.live.seat,
      now - SPAN,
      data.overload ? red : steadiness < 0.65 ? '#ff9f66' : cyan,
      4
    );
    // Crisp live electron-tip dots on Hull-G and Seat-G traces
    if (this.live.count > 0) {
      const tipIdx = (this.live.head + SIZE - 1) % SIZE;
      const tipX = clamp(16 + (this.live.time[tipIdx] - (now - SPAN)) * 80, 16, 496);
      ctx.fillStyle = '#fff2c2';
      ctx.beginPath();
      ctx.arc(tipX, y(this.live.hull[tipIdx]), 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = data.overload ? '#ff9bb8' : steadiness < 0.65 ? amber : '#d6ffff';
      ctx.beginPath();
      ctx.arc(tipX, y(this.live.seat[tipIdx]), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }

    const best = this.best;
    if (best) {
      // A dashed reference remains visible even when following it exactly.
      const offset = this.phase === 'ready' ? Math.min(0, best.time[0]) : now - this.entry - SPAN;
      ctx.setLineDash([9, 8]);
      plot(best, best.hull, offset, 'rgba(227,210,255,0.64)', 5);
      ctx.setLineDash([]);
      label('BEST', 22, 96, 26, '#decaf3');
    }
    if (report) {
      // The requested answer temporarily uses only the plot. The live trace
      // continues sampling and the signed loads, reserve and bed remain visible.
      ctx.fillStyle = '#082633';
      ctx.fillRect(8, 64, 496, 115);
      const row = report.length <= 3 ? 36 : 28;
      const first = 121 - (report.length - 1) * row / 2 + row / 3;
      report.forEach((line, i) => label(line, 16, first + i * row, row, white, 480));
    } else {
      // Crisp AGSM brace pill (upper-left beside BEST if present)
      if (data.agsmActive) {
        const ax = best ? 102 : 22;
        ctx.fillStyle = `rgba(12, 62, 46, ${(0.72 + pulse * 0.22).toFixed(2)})`;
        ctx.fillRect(ax, 74, 72, 24);
        ctx.strokeStyle = emerald;
        ctx.lineWidth = 2;
        ctx.strokeRect(ax + 1, 75, 70, 22);
        label('AGSM', ax + 11, 93, 21, '#e8fff5', 56);
      }

      // Upper-margin telemetry strip (y=37, size 15, cap top ~26..37 — clear of header y=3..22 and HULL/SEAT cap top ~44)
      const showOrbitalScope = flight?.expedition !== false;
      if (flight) {
        const heat = clamp(data.reentryHeat ?? flight.reentryHeat ?? 0, 0, 1);
        const chain = flight.flowChain ?? 0;
        if (heat > 0.12) {
          label(`HEAT ${Math.round(heat * 100)}%`, 16, 37, 15, heat > 0.55 ? red : gold, 108);
          ctx.fillStyle = 'rgba(255, 88, 144, 0.22)';
          ctx.fillRect(114, 29, 86, 5);
          ctx.fillStyle = heat > 0.65 ? '#ff5890' : heat > 0.35 ? amber : gold;
          ctx.fillRect(114, 29, 86 * heat, 5);
        } else if (chain >= 1) {
          label(`CHAIN x${Math.min(10, Math.round(chain))}`, 16, 37, 15, cyan, 128);
        } else if (showOrbitalScope && flight.karmanAltitudeM != null && data.air) {
          label(`KARM ${Math.round(flight.karmanAltitudeM)}m`, 16, 37, 15, '#9eefff', 148);
        }
      }

      // Upper-margin right Karman % & atmospheric layer context chip (y=37, clear of header y=3..22 and HULL/SEAT cap top ~44)
      const karmanPct = Math.round(clamp(data.karmanFraction ?? 0, 0, 1) * 100);
      if (showOrbitalScope && (karmanPct >= 20 || (data.reentryHeat ?? 0) > 0.12)) {
        const layerTag = data.atmosphereLayer === 'EXOSPHERE' ? 'EXO' : (data.atmosphereLayer ?? 'TROPO');
        ctx.textAlign = 'right';
        label(
          `KRM ${karmanPct}% · ${layerTag}`,
          496,
          37,
          15,
          karmanPct >= 95 ? gold : '#9eefff',
          176
        );
        ctx.textAlign = 'left';
      }

      // Bottom-left motorSteadiness warning pill when pilot steadiness degrades
      if (unsteady) {
        ctx.fillStyle = 'rgba(58, 22, 10, 0.85)';
        ctx.fillRect(22, 152, 126, 21);
        ctx.strokeStyle = steadiness < 0.65 ? red : amber;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(22, 152, 126, 21);
        label(
          `STEADY ${Math.round(steadiness * 100)}%`,
          29,
          168,
          16,
          steadiness < 0.65 ? '#ffb0c8' : '#ffe0a8',
          112
        );
      }

      // Bottom-center timingGrade flash badge (PERFECT gleaming gold / CLEAN crisp mint)
      if (data.timingGrade === 'PERFECT') {
        const px = 198;
        ctx.fillStyle = `rgba(92, 66, 8, ${(0.76 + pulse * 0.2).toFixed(2)})`;
        ctx.fillRect(px, 149, 116, 24);
        ctx.strokeStyle = pulse > 0.5 ? '#fff3b0' : gold;
        ctx.lineWidth = 2;
        ctx.strokeRect(px + 1, 150, 114, 22);
        ctx.textAlign = 'center';
        label('PERFECT', px + 58, 168, 20, '#fff7cc', 108);
        ctx.textAlign = 'left';
      } else if (data.timingGrade === 'CLEAN') {
        const px = 212;
        ctx.fillStyle = 'rgba(8, 52, 48, 0.82)';
        ctx.fillRect(px, 152, 88, 21);
        ctx.strokeStyle = emerald;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px + 1, 153, 86, 19);
        ctx.textAlign = 'center';
        label('CLEAN', px + 44, 168, 16, '#ccffea', 80);
        ctx.textAlign = 'left';
      }
    }
    const reserveColor = reserve !== null && reserve < 0.2 ? red : cyan;
    label(rating === null ? 'CRADLE —' : 'CRADLE ' + rating + 'g', 16, 212, 33, white, 234);
    label(reserve === null ? 'RSV —' : 'RSV ' + Math.round(reserve * 100) + '%', 265, 212, 35, reserveColor, 226);
    ctx.fillStyle = '#254854';
    ctx.fillRect(16, 220, 480, 9);
    ctx.fillStyle = reserveColor;
    if (reserve !== null) ctx.fillRect(16, 220, 480 * reserve, 9);

    const held = seatIfHeld(data);
    const route = routeLabel(flight);
    const stage = data.carve === 'released' && !data.releaseReady ? 'UNLOADED' : data.carve.toUpperCase();
    const status = data.wet
      ? 'DEPTH ' + Math.round(data.depth) + 'm  BED ' + (data.clearance === null ? '—' : Math.round(data.clearance) + 'm')
      : route || (flight ? flight.chart.qualifications.length + '/3    ' + stage : stage);
    if (held !== null && !route) {
      const risk = held > 7.5 && !data.overload;
      label('IF HELD 0.5s · SEAT ' + held.toFixed(1) + 'g', 16, 262, 32, risk ? red : gold);
    } else {
      label(status, 16, 262, data.wet ? 35 : 30, data.near ? red : data.lowBed ? gold : cyan);
    }
    // The full-width emergency strip is composited last, in every CRT mode.
    const action = (flight?.destination ? routeAction(flight) : flight?.cue.trim()) ||
      (data.wet ? flight?.medium.toUpperCase() : data.air ? '1 • POLAR' : 'R • GET BEARING');
    if (report) label('VHF 243 · R TO REPEAT', 16, 302, 34, gold);
    else if (!data.hazard && !data.recovering && !timedAction(data)) label(action ?? '', 16, 302, 34, gold);
    ctx.restore();
  }
}
