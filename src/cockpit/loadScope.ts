import { checkingTail, chorusGuidance, crewWarning, drawFormation, formationReadings, formationStatus, hasContact, holdingStation, orbitalPrediction, plotMode, contactColor } from './formationScope';
import { wakePhase, wakeProgress } from './wakeSignal';
import { loadHistory, SIZE, SPAN, Trace } from './loadHistory';
import { seatIfHeld } from './loadForecast';
import { LESSONS } from '../sim/flightJudge';
import { nextQualification } from '../sim/flightMastery';
import { clamp } from '../sim/math';
import type { SimSignals } from '../sim/types';
import { loadWarning, routeAction, routeLabel, timedAction, type Instruments } from './flightInstruments';

const G_GRID = [-15, -10, -5, 0, 5, 10, 15] as const;
const BEST_TRACE_DASH: number[] = [9, 8];

interface PeakState {
  peak: number;
  peakX: number;
}

function gToY(g: number, compact: boolean, factor: number): number {
  return compact ? 169 - (g * 1.4) / factor : 124 - (g * 3.25) / factor;
}

function drawScopeLabel(
  ctx: CanvasRenderingContext2D,
  s: string,
  x: number,
  y: number,
  size: number,
  color: string,
  width = 472
): void {
  ctx.font = 'bold ' + size + 'px monospace';
  ctx.fillStyle = color;
  ctx.fillText(s, x, y, width);
}

function plotScopeTrace(
  ctx: CanvasRenderingContext2D,
  trace: Trace,
  values: Float64Array,
  origin: number,
  color: string,
  thickness: number,
  start: number,
  width: number,
  compact: boolean,
  factor: number,
  trackSeat: Float64Array | null,
  peakState: PeakState
): void {
  ctx.beginPath();
  ctx.lineWidth = thickness;
  ctx.lineJoin = 'round';
  ctx.strokeStyle = color;
  for (let j = trace.count; j > 0; j--) {
    const i = (trace.head + SIZE - j) % SIZE;
    const x = start + ((trace.time[i] - origin) * width) / SPAN;
    if (x < start - 1e-6 || x > 497) continue;
    const value = values[i];
    ctx.lineTo(x, gToY(value, compact, factor));
    if (
      trackSeat !== null &&
      values === trackSeat &&
      loadWarning(value) &&
      Math.abs(value) > Math.abs(peakState.peak)
    ) {
      peakState.peak = value;
      peakState.peakX = x;
    }
  }
  ctx.stroke();
}

// Local visual comparison only. A pass must traverse the producer's load, release and
// exit phases in order, then settle. Never award a rating or infer a pass from boost.
export class LoadScope {
  private readonly fallback = new Trace();
  private readonly peakState: PeakState = { peak: 0, peakX: 0 };
  private history?: Trace;
  get live() { return this.history ?? this.fallback; }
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
      this.fallback.count = 0;
      this.phase = this.previous = 'ready';
      this.entry = -Infinity;
    } else if (now === this.last) return;
    this.last = now;
    this.history = loadHistory(data.run, data.flight);
    // Standalone displays without a simulation feed can only sample on paint.
    if (!this.history && now - this.lastSample >= 1 / 30 - 1e-6) {
      this.fallback.push(now, data.hull, data.seat);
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

  drawPeakHeader(ctx: CanvasRenderingContext2D, data: Instruments, now: number, page: string): void {
    let peak = loadWarning(data.seat) ? data.seat : 0;
    const trace = this.live;
    for (let j = trace.count; j > 0; j--) {
      const i = (trace.head + SIZE - j) % SIZE;
      const seat = trace.seat[i];
      if (trace.time[i] >= now - SPAN - 1e-7 && trace.time[i] <= now + 1e-7 &&
          loadWarning(seat) && Math.abs(seat) > Math.abs(peak)) peak = seat;
    }
    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#3d1224';
    ctx.fillRect(12, 0, 488, 27);
    ctx.font = 'bold 28px monospace';
    ctx.fillStyle = '#ffde91';
    ctx.fillText('SEAT ' + data.seat.toFixed(1) + 'g', 63, 23, 169);
    ctx.fillStyle = '#8be5ff';
    ctx.fillText(page, 248, 23, 82);
    ctx.fillStyle = '#ffffff';
    if (peak) ctx.fillText('PK ' + (peak > 0 ? '+' : '') + peak.toFixed(1) + 'g', 345, 23, 150);
    ctx.restore();
  }

  draw(ctx: CanvasRenderingContext2D, data: Instruments, now: number, report?: readonly string[],
    bearing?: string, story?: string, tailTab = false) {
    const { flight, hull, seat, reserve, rating } = data;
    const gold = '#ffcf65', cyan = '#54ffeb', white = '#f1ffff', red = '#ff5890';
    const emerald = '#58ffae', amber = '#ff9f1c';
    const steadiness = clamp(data.motorSteadiness ?? 1, 0, 1);
    const unsteady = steadiness < 0.92;
    const pulse = 0.5 + 0.5 * Math.sin(now * 10);
    ctx.save();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#03131b';
    ctx.fillRect(0, 29, 512, 291);

    const c = flight?.chorus;
    const orbit = flight?.world === 'roche_slingshot';
    // Submersion needs the dive scale but never cancels a live track.
    const contact = hasContact(c);
    const paired = contact && !data.wet;
    // Preserve the same six-second window in and out of distress.
    // On overload give the numbers their own rows and the plot the
    // whole vertical sweep. Calls cannot interrupt a recovery.
    const distress = data.overload || data.recovering || data.blackout;
    const expanded = distress && !report && !bearing;
    const motion = expanded && paired;
    const compact = paired && !distress;
    const checking = !tailTab && c && checkingTail(flight, now) && !report && !data.hazard && !data.recovering;
    // A normal bearing already has a dedicated line below the reserve.
    // Keep the same four rows and full trace throughout the radio call.
    // Only a second line of predictions needs the extra horizontal space.
    const stacked = compact && !report && !(bearing && (orbitalPrediction(c) || seatIfHeld(data) !== null));
    const start = compact || expanded ? 244 : 16;
    const width = 496 - start;
    const top = compact ? 146 : 70;
    const height = 182 - top;
    ctx.save();
    if (stacked) {
      // Keep the same calibrated local y-axis in both sizes. The base
      // stays at 182 while the upper edge moves from 146 up to 110.
      ctx.translate(0, -182);
      ctx.scale(1, 2);
    } else if (expanded) {
      // In distress the full load column stays put. A wingmate needs
      // three rows above the plot for range, closure, relative speed
      // and the bank-sensitive side and height of the other craft.
      // Preserve its full six seconds and calibrated, signed sweep.
      const inset = motion ? 68 : -35;
      ctx.translate(0, 182 * inset / height);
      ctx.scale(1, 1 - inset / height);
    }
    if (compact) {
      ctx.fillStyle = '#001018';
      ctx.fillRect(start - 3, top, width + 8, height);
    }
    // Never let the writing head or a negative spike bleed into the
    // next row, even at the bottom of the scale on the enlarged trace.
    ctx.beginPath();
    ctx.rect(start - 4, top, width + 11, height);
    ctx.clip();
    // Double the range when necessary, preserving sign, zero and
    // the ratio between hull and seat. One extreme contact must not
    // flatten other loads against the glass for the rest of the sweep.
    // Keep the selected range until that sample scrolls off the screen.
    const trace = this.live;
    let low = Math.min(hull, seat);
    let high = Math.max(hull, seat);
    for (let j = trace.count; j > 0; j--) {
      const i = (trace.head + SIZE - j) % SIZE;
      if (trace.time[i] < now - SPAN - 1e-7 || trace.time[i] > now + 1e-7) continue;
      low = Math.min(low, trace.seat[i], trace.hull[i]);
      high = Math.max(high, trace.seat[i], trace.hull[i]);
    }
    const range = Math.max(1, -low / (compact ? 6 : 15), high / (compact ? 13 : 15));
    const factor = 2 ** Math.ceil(Math.log2(range));
    // Translucent safe physiological envelope (-2.6g .. +7.5g)
    const ySafeTop = gToY(7.5, compact, factor);
    const ySafeBot = gToY(-2.6, compact, factor);
    ctx.fillStyle = data.agsmActive ? 'rgba(88, 255, 174, 0.08)' : 'rgba(84, 255, 235, 0.045)';
    ctx.fillRect(start, ySafeTop, width, ySafeBot - ySafeTop);
    if (data.agsmActive) {
      // Active AGSM raises effective tolerance visually along the +7.5g rail
      ctx.fillStyle = 'rgba(88, 255, 174, 0.55)';
      ctx.fillRect(start, ySafeTop - 1, width, 2);
    }
    // Leave the signed zero reference, but omit minor grid lines on
    // the half-width plot.
    for (const g of G_GRID) {
      if (compact && g !== 0) continue;
      ctx.fillStyle = g === 0 ? '#427386' : '#16343f';
      ctx.fillRect(start, gToY(g * factor, compact, factor), width, g === 0 ? 4 : 2);
    }
    ctx.fillStyle = compact ? '#6095a9' : '#387280';
    for (let i = 0; i <= SPAN; i++) {
      const x = start + i * width / SPAN;
      if (compact) {
        ctx.fillRect(x - 2, top, 4, i % 3 ? 9 : 14);
        ctx.fillRect(x - 2, top + height - 5, 4, 5);
      } else ctx.fillRect(x, top, 2, height);
    }
    // Subtle scope warning border when pilot motorSteadiness drops (post-G-LOC tremor / fatigue)
    if (unsteady) {
      ctx.strokeStyle = steadiness < 0.65
        ? `rgba(255, 88, 144, ${(0.45 + pulse * 0.4).toFixed(2)})`
        : `rgba(255, 159, 28, ${(0.35 + pulse * 0.35).toFixed(2)})`;
      ctx.lineWidth = 2.5;
      ctx.strokeRect(start, top, width, height);
    }
    this.peakState.peak = 0;
    this.peakState.peakX = 0;
    plotScopeTrace(ctx, this.live, this.live.hull, now - SPAN, gold, stacked ? 8 : compact ? 14 : 12, start, width, compact, factor, null, this.peakState);
    plotScopeTrace(
      ctx,
      this.live,
      this.live.seat,
      now - SPAN,
      steadiness < 0.65 ? '#ff9f66' : cyan,
      stacked ? 4 : compact ? 7 : 6,
      start,
      width,
      compact,
      factor,
      this.live.seat,
      this.peakState
    );
    const { peak, peakX } = this.peakState;
    // Crisp live electron-tip dots on Hull-G and Seat-G traces
    if (this.live.count > 0) {
      const tipIdx = (this.live.head + SIZE - 1) % SIZE;
      const tipX = clamp(start + (this.live.time[tipIdx] - (now - SPAN)) * width / SPAN, start, 496);
      ctx.fillStyle = '#fff2c2';
      ctx.beginPath();
      ctx.arc(tipX, gToY(this.live.hull[tipIdx], compact, factor), compact ? 4 : 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = data.overload ? '#ff9bb8' : steadiness < 0.65 ? amber : '#d6ffff';
      ctx.beginPath();
      ctx.arc(tipX, gToY(this.live.seat[tipIdx], compact, factor), compact ? 3 : 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // A hard excursion reads even at 720p. Show the unsafe portions of
    // the actual seat trace in red through both overload and recovery.
    ctx.fillStyle = red;
    for (let j = this.live.count; j > 0; j--) {
      const index = (this.live.head + SIZE - j) % SIZE;
      const g = this.live.seat[index];
      if (!loadWarning(g)) continue;
      const x = start + (this.live.time[index] - now + SPAN) * width / SPAN;
      if (x < start - 1e-6 || x > 497) continue;
      ctx.fillRect(x - 5, gToY(g, compact, factor) - 6, 11, 12);
    }
    // A tall red cursor and a white centre tie the signed peak label
    // to its actual instant. Even one tick survives at cockpit distance.
    // Paint the white peak centre last so a fresh record never
    // disappears behind the red live writing head.
    ctx.fillStyle = data.overload ? red : white;
    ctx.fillRect(487, gToY(seat, compact, factor) - 7, 16, 14);
    if (peak) {
      ctx.fillStyle = red;
      ctx.fillRect(peakX - 5, top, 10, height);
      ctx.fillStyle = white;
      ctx.fillRect(peakX - 6, gToY(peak, compact, factor) - 4, 12, 8);
    }
    ctx.restore();

    // A tail check, a radio request or a full-width graph leaves no
    // spare row. Retain the signed six-second peak next to the live
    // numbers instead. Never cover a dive limit or a bearing.
    const partOfHeader = !!peak && !expanded && (!stacked || checking);
    // At 720p the two columns need an eight-pixel gutter or the
    // load units can appear to run directly into the track numbers.
    const loadWidth = partOfHeader ? 153 : motion ? 210 : 222;
    const loadSize = expanded ? 24 : 20;
    drawScopeLabel(ctx, 'HULL ' + hull.toFixed(1) + 'g', 16, 60, loadSize, gold, loadWidth);
    drawScopeLabel(ctx, 'SEAT ' + seat.toFixed(1) + 'g', expanded ? 16 : partOfHeader ? 180 : 267,
      expanded ? 100 : 60, loadSize, data.overload ? red : cyan, loadWidth);
    if (expanded) drawScopeLabel(ctx, SPAN + 's · ±' + 15 * factor + 'g', 16, 178, 35, cyan, 220);
    if (motion) {
      const r = formationReadings(c);
      ctx.fillStyle = '#092331';
      ctx.fillRect(238, 31, 267, 104);
      ctx.fillStyle = '#357289';
      ctx.fillRect(235, 31, 4, 104);
      drawScopeLabel(ctx, r.arc + ' ' + r.range, 248, 60, 35, gold, 118);
      drawScopeLabel(ctx, r.closure, 380, 60, 35, white, 118);
      drawScopeLabel(ctx, r.speed, 248, 99, 37, white, 165);
      drawScopeLabel(ctx, 'm/s', 428, 99, 34, cyan, 70);
      drawScopeLabel(ctx, r.side + ' ' + r.vertical, 248, 132, 34, cyan, 250);
    }
    const showFactor = stacked && !checking && factor > 1;
    if (peak) {
      const x = expanded ? 12 : partOfHeader ? 343 : 245;
      const topY = expanded ? 108 : partOfHeader ? 44 : 67;
      const w = expanded ? 222 : partOfHeader ? 158 : showFactor ? 186 : 251;
      ctx.fillStyle = '#491627';
      ctx.fillRect(x, topY, w, partOfHeader ? 20 : 37);
      ctx.fillStyle = red;
      ctx.fillRect(x, topY, 6, partOfHeader ? 20 : 37);
      drawScopeLabel(ctx, 'PK ' + (peak > 0 ? '+' : '') + peak.toFixed(1) + 'g',
        x + 10, expanded ? 139 : partOfHeader ? 59 : 98, partOfHeader ? 19 : 37, white, w - 14);
    }
    const best = this.best;
    if (best && !compact && !expanded) {
      // A dashed reference remains visible even when following it exactly.
      const offset = this.phase === 'ready' ? Math.min(0, best.time[0]) : now - this.entry - SPAN;
      // An old hull excursion never drives today's range or escapes
      // the comparison window into the reserve or load labels.
      ctx.save();
      ctx.beginPath();
      ctx.rect(start, top, width, height);
      ctx.clip();
      ctx.setLineDash(BEST_TRACE_DASH);
      plotScopeTrace(ctx, best, best.hull, offset, 'rgba(227,210,255,0.64)', 5, start, width, compact, factor, null, this.peakState);
      ctx.restore();
      drawScopeLabel(ctx, 'BEST', 22, 96, 26, '#decaf3');
    }
    if (data.throughWater !== null && !report && !data.overload && !data.recovering && !data.blackout) {
      ctx.fillStyle = '#0b2834';
      ctx.fillRect(14, 70, 484, 38);
      const limit = data.couplingLimit === null ? '' : ' · TOW <' + data.couplingLimit;
      drawScopeLabel(ctx, 'WATER ' + data.throughWater.toFixed(1) + ' M/S' + limit, 18, 101, 36, data.tooFast ? red : white);
    }
    // Keep timed stick advice, wind work and the bottom action on separate
    // lines. The full history returns on overload or a recovery command.
    const glide = c?.mode === 'practice' && c.glide.crosswind ? c.glide : undefined;
    if (glide && (glide.target || glide.receipt) && !report && !data.hazard &&
        !data.overload && !data.recovering && !data.blackout && !data.wet) {
      ctx.fillStyle = '#0b2834';
      ctx.fillRect(14, 70, 484, 69);
      // The active throw and its duration share the action strip. Keep
      // the instrument rows for physical targets and work in either mode.
      const target = glide.preferFine && glide.fine ? glide.target.replace(/^\[\d\] /, '') : glide.target;
      if (target) drawScopeLabel(ctx, target, 18, 100, 34, white);
      if (glide.receipt) drawScopeLabel(ctx, glide.receipt, 18, 133, 30, cyan);
    }
    if (stacked) {
      const r = formationReadings(c);
      drawScopeLabel(ctx, r.arc + ' ' + r.range, 16, 90, 33, gold, 220);
      drawScopeLabel(ctx, r.side + ' ' + r.vertical, 16, 119, 33, cyan, 220);
      drawScopeLabel(ctx, r.closure, 16, 149, 33, white, 220);
      drawScopeLabel(ctx, r.speed, 16, 178, 33, white, 148);
      drawScopeLabel(ctx, 'm/s', 171, 178, 30, cyan, 63);
      if (showFactor) drawScopeLabel(ctx, '×' + factor, peak ? 441 : 245, 98, 36, white, peak ? 57 : 250);
      if (!peak && !checking && !showFactor) {
        ctx.fillStyle = '#235161';
        ctx.fillRect(245, 82, 251, 7);
        ctx.fillStyle = white;
        ctx.fillRect(368, 71, 5, 29);
        ctx.fillStyle = contactColor(c);
        const scale = Math.max(24, c.range * 0.55);
        ctx.fillRect(363 + 116 * clamp(c.right / scale, -1, 1), 71, 15, 29);
      }
    } else if (compact) drawFormation(ctx, c, orbit);
    if (checking) {
      const x = stacked ? 245 : 12;
      const row = stacked ? 67 : 146;
      ctx.fillStyle = '#19335d';
      const diveTrack = contact && data.wet;
      ctx.fillRect(x, row, diveTrack ? 488 : stacked ? 251 : 220, 36);
      drawScopeLabel(ctx, contact ? 'TAIL LIVE' : 'NO TRACK', x + 8, row + 30, 35, white, 204);
      if (diveTrack) {
        // Keep speed, bed, depth and guidance in their dedicated rows.
        const r = formationReadings(c);
        drawScopeLabel(ctx, r.arc + ' ' + r.range + ' ' + r.side, 233, row + 30, 35, cyan, 260);
      }
    }
    if (report) {
      // The requested answer temporarily uses only the plot. The live trace
      // continues sampling and the signed loads, reserve and bed remain visible.
      ctx.fillStyle = '#082633';
      ctx.fillRect(8, 64, 496, 115);
      const row = report.length <= 3 ? 36 : 28;
      const first = 121 - (report.length - 1) * row / 2 + row / 3;
      for (let i = 0; i < report.length; i++) drawScopeLabel(ctx, report[i], 16, first + i * row, row, white, 480);
    } else {
      // Crisp AGSM brace pill (upper-left beside BEST if present)
      if (data.agsmActive) {
        const ax = best ? 102 : 22;
        ctx.fillStyle = `rgba(12, 62, 46, ${(0.72 + pulse * 0.22).toFixed(2)})`;
        ctx.fillRect(ax, 74, 72, 24);
        ctx.strokeStyle = emerald;
        ctx.lineWidth = 2;
        ctx.strokeRect(ax + 1, 75, 70, 22);
        drawScopeLabel(ctx, 'AGSM', ax + 11, 93, 21, '#e8fff5', 56);
      }

      // Upper-margin telemetry strip (y=38, size 17 bold, span ~26..38 — clear of tab bar y=0..21 and HULL/SEAT cap top ~44)
      const showOrbitalScope = flight?.expedition !== false;
      if (flight) {
        const heat = clamp(data.reentryHeat ?? flight.reentryHeat ?? 0, 0, 1);
        const chain = flight.flowChain ?? 0;
        if (heat > 0.12) {
          drawScopeLabel(ctx, `HEAT ${Math.round(heat * 100)}%`, 16, 38, 17, heat > 0.55 ? '#ff94b4' : gold, 94);
          ctx.fillStyle = 'rgba(255, 148, 180, 0.24)';
          ctx.fillRect(114, 29, 86, 5);
          ctx.fillStyle = heat > 0.65 ? '#ff94b4' : heat > 0.35 ? amber : gold;
          ctx.fillRect(114, 29, 86 * heat, 5);
        } else if (chain >= 1) {
          drawScopeLabel(ctx, `CHAIN x${Math.min(10, Math.round(chain))}`, 16, 38, 17, '#b8f6ff', 152);
        } else if (showOrbitalScope && flight.karmanAltitudeM != null && data.air) {
          drawScopeLabel(ctx, `KARM ${Math.round(flight.karmanAltitudeM)}m`, 16, 38, 17, '#b8f6ff', 168);
        }
      }

      // Upper-margin right Karman % & atmospheric layer context chip (y=38, clear of tab bar y=0..21, HULL/SEAT cap top ~44, and motion box)
      const karmanPct = Math.round(clamp(data.karmanFraction ?? 0, 0, 1) * 100);
      if (showOrbitalScope && !motion && (karmanPct >= 20 || (data.reentryHeat ?? 0) > 0.12)) {
        const layerTag = data.atmosphereLayer === 'EXOSPHERE' ? 'EXO' : (data.atmosphereLayer ?? 'TROPO');
        ctx.textAlign = 'right';
        drawScopeLabel(ctx, 
          `KRM ${karmanPct}% · ${layerTag}`,
          496,
          38,
          17,
          karmanPct >= 95 ? gold : '#b8f6ff',
          224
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
        drawScopeLabel(ctx, 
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
        drawScopeLabel(ctx, 'PERFECT', px + 58, 168, 20, '#fff7cc', 108);
        ctx.textAlign = 'left';
      } else if (data.timingGrade === 'CLEAN') {
        const px = 212;
        ctx.fillStyle = 'rgba(8, 52, 48, 0.82)';
        ctx.fillRect(px, 152, 88, 21);
        ctx.strokeStyle = emerald;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(px + 1, 153, 86, 19);
        ctx.textAlign = 'center';
        drawScopeLabel(ctx, 'CLEAN', px + 44, 168, 16, '#ccffea', 80);
        ctx.textAlign = 'left';
      }
    }
    const reserveColor = reserve !== null && reserve < 0.2 ? red : cyan;
    const stress = Math.max(1 - data.perfusion, data.redout);
    const effort = data.exertion;
    const gauge = 1 - data.perfusion > 0.04 ? 'PERF ' + Math.round(100 * data.perfusion) + '%'
      : data.redout > 0.04 ? 'RED ' + Math.round(100 * data.redout) + '%'
      : effort > 0.2 ? 'EFFORT ' + Math.round(100 * effort) + '%'
      : rating === null ? 'CRADLE —' : 'CRADLE ' + rating + 'g';
    drawScopeLabel(ctx, gauge, 16, 212, 33, stress > 0.04 ? red : effort > 0.2 ? gold : white, 234);
    drawScopeLabel(ctx, reserve === null ? 'RSV —' : 'RSV ' + Math.round(reserve * 100) + '%', 265, 212, 35, reserveColor, 226);
    ctx.fillStyle = '#254854';
    ctx.fillRect(16, 220, 480, 9);
    ctx.fillStyle = reserveColor;
    if (reserve !== null) ctx.fillRect(16, 220, 480 * reserve, 9);

    const held = seatIfHeld(data);
    const route = routeLabel(flight);
    const stage = data.carve === 'released' && !data.releaseReady ? 'UNLOADED' : data.carve.toUpperCase();
    const status = data.wet
      ? 'DEPTH ' + Math.round(data.depth) + 'm BED ' + (data.clearance === null ? '—' : Math.round(data.clearance) + 'm')
        + ' ' + data.pressure + 'kPa'
      : route || (flight ? flight.chart.qualifications.length + '/3    ' + stage : stage);
    // A normal request uses one row. A trajectory also borrows the two
    // small graph panes. The six-second traces continue recording below.
    const prediction = bearing && c ? orbitalPrediction(c) : '';
    const rim = prediction.startsWith('RIM HIT');
    const split = prediction.lastIndexOf(' · ');
    // Keep the contact miss, moon clearance and own-ship turn visible
    // together. The bearing row retains room for the emergency strip.
    const parts = prediction ? prediction.split(' · ') : undefined;
    const lunar = parts?.length === 3 && parts[1].startsWith('LYRA ')
      ? parts : undefined;
    const heldRisk = held !== null && !route;
    const radioStrip = bearing && (prediction || heldRisk || data.wet);
    if (radioStrip) {
      const mode = prediction && plotMode(c);
      const direction = mode ? bearing.replace(/^VHF · (?:VELVET|CHORUS) /, '') + ' ' + mode :
        bearing.replace(/^VHF · (?:VELVET|CHORUS) /, 'VHF ');
      ctx.fillStyle = '#113744';
      ctx.fillRect(12, 146, split >= 0 ? 488 : 226, 36);
      const answer = split < 0 ? '' : lunar ? lunar[0].replace(' IN ', ' ') : prediction.slice(split + 3);
      // Keep a fixed gutter. Spend the remaining glass on the longer
      // readout instead of crushing a full bearing, mode and horizon.
      const width = answer ? clamp(Math.round(456 * direction.length / (direction.length + answer.length)),
        154, 251) : 214;
      drawScopeLabel(ctx, direction, 16, 177, 36, white, width);
      if (answer) {
        const boundary = 16 + width + 12;
        ctx.fillStyle = gold;
        ctx.fillRect(boundary - 2, 150, 4, 27);
        drawScopeLabel(ctx, answer, boundary + 12, 177, 36, lunar && rim ? red : cyan, 496 - boundary - 12);
      }
    }
    if (heldRisk) {
      const risk = held > 7.5 && !data.overload;
      drawScopeLabel(ctx, 'IF HELD 0.5s · SEAT ' + held.toFixed(1) + 'g', 16, 262, 32, risk ? red : gold);
    } else if (paired && bearing) {
      ctx.fillStyle = '#113744';
      ctx.fillRect(12, 231, 488, 38);
      if (lunar) {
        drawScopeLabel(ctx, lunar[1].replace(' IN ', ' '), 16, 264, 36, /IMPACT|WING HIT/.test(lunar[1]) ? red : white, 245);
        drawScopeLabel(ctx, lunar[2], 272, 264, 36, cyan, 224);
      } else {
        drawScopeLabel(ctx, prediction ? (split < 0 ? prediction : prediction.slice(0, split)) : bearing, 18, 264, 38, rim ? red : white);
      }
    } else if (story && !data.wet) {
      ctx.fillStyle = '#113744';
      ctx.fillRect(12, 231, 488, 38);
      drawScopeLabel(ctx, story, 18, 264, 37, white);
    } else if (paired && !route) {
      // During a stable rendezvous the action strip already runs the
      // five-second clock. Show the two live limits beside it, and keep
      // the timer here instead when a safety message takes that strip.
      const line = orbit && holdingStation(c) && !data.hazard && !data.recovering && !timedAction(data)
        ? '16–75m · ΔV ≤3 m/s' : formationStatus(c, orbit, flight?.world);
      const sahara = flight?.world === 'grand_harmonic';
      if (sahara && wakePhase(c) === 'earned' && c.pilotCue !== 'VELVET · COOLING') {
        // Preserve the stamp without attaching a success word to an
        // amber loss. Leave the full signed value and its units visible.
        drawScopeLabel(ctx, line.replace('TRAIL · WAKE ', 'TRAIL '), 16, 262, 37, contactColor(c), 322);
        ctx.fillStyle = '#123848';
        ctx.fillRect(351, 233, 145, 36);
        drawScopeLabel(ctx, c.wingmate?.carry?.earned ? 'CARRY ✓' : 'LIFT ✓', 361, 262, 34, white, 125);
      } else {
        drawScopeLabel(ctx, line + (sahara ? wakeProgress(c) : ''), 16, 262, 37, contactColor(c));
      }
    } else {
      drawScopeLabel(ctx, status, 16, 262, data.wet ? 35 : 30, data.near ? red : data.lowBed ? gold : cyan);
    }
    // The full-width emergency strip is composited last, in every CRT mode.
    const action = chorusGuidance(flight) || (flight?.destination ? routeAction(flight) : flight?.cue.trim()) ||
      (data.wet ? flight?.medium.toUpperCase() : data.air ? '1 • POLAR' : 'R • GET BEARING');
    if (report) drawScopeLabel(ctx, 'VHF 243 · R TO REPEAT', 16, 302, 34, gold);
    else if (!data.hazard && !data.recovering && !timedAction(data) && !crewWarning(flight)) drawScopeLabel(ctx, action ?? '', 16, 302, 37, gold);
    ctx.restore();
  }
}
