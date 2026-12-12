import { workSplit } from '../sim/crosswindPanel';
import { FLIGHT_WORLDS, supportRating, type FlightChart, type FlightWorld } from '../sim/flightMastery';
import type { ChorusFlight } from '../sim/chorus';
import { checkpoints, FINISH, leg, LOCK_LIMITS, sampleTick, type Attempt, type Direction, type Maneuver, type RescueLog, type Tape } from './rescueLog';
import { BRIEFING, dispatch } from './rescue';
import { REGION_NAMES } from './expedition';
import './chorusBoard.css';

type Drill = 'crosswind' | 'ridge' | 'column' | 'lyra' | 'crest' | 'trough' | 'channel';
const station: Record<FlightWorld, {
  primary: string; brief: string; color: string; glyph: string;
  drills?: [Drill, string][];
}> = {
  calibration: {
    primary: 'Soar', color: '#96ebff', glyph: 'M2 19 10 7l4 6 3-4 6 10Z M7 12l3 1 2-3',
    brief: 'Cut power with 0. Ride the glacier wave, bank across the jet or link the slope and two thermals.',
    drills: [['crosswind', 'Crosswind'], ['ridge', 'Lift Chain']],
  },
  twin_mirrors: {
    primary: 'Dive', color: '#43e8db', glyph: 'M1 10q3-4 6 0t6 0 6 0 5 0M1 16q3-4 6 0t6 0 6 0 5 0',
    brief: 'Dive for the orange recorder. Compare skips half a wave apart. Offshore, idle near the beacon for a hidden track.',
    drills: [['crest', 'Surf · Crest'], ['trough', 'Surf · Trough'], ['channel', 'Offshore · Recorder']],
  },
  roche_slingshot: {
    primary: 'Match', color: '#c7a3ff', glyph: 'M18 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0ZM3 13C-7 29 31 2 21 7L18 8',
    brief: 'Hold Space for jets. Use Shift/X for speed, Q/E to slide and pitch for height. R forecasts the pass.',
    drills: [['lyra', 'Lyra intercept']],
  },
  grand_harmonic: {
    primary: 'Lift', color: '#ffd166', glyph: 'M6 12a6 6 0 1 1 12 0M1 13h22M4 17h16M8 21h8',
    brief: 'Slide one span right and watch the mirror. In Sun Column cut power, gain 55 m and retain 75% speed.',
    drills: [['column', 'Sun Column']],
  },
  velvet_shear: {
    primary: 'Lead', color: '#ff96bf', glyph: 'M1 8 12 12 23 8 12 3ZM1 13l11 4 11-4M1 18l11 4 11-4',
    brief: 'Rock A–D–A. Hold D twice as long as A and cross level. Let Velvet pass, then add a little power.',
  },
  free_flight: {
    primary: 'Return', color: '#a8e591', glyph: 'M3 18 9 6h6l6 12h-5l-2-6h-4l-2 6ZM1 21h22',
    brief: 'Scout the ice arch and the southern coast. Match height and speed before committing to the crossing.',
  },
};

function flightSchool(active?: ChorusFlight) {
  const selected = active?.mode === 'practice' ? active : undefined;
  const drill = selected?.openWater ? 'channel' : selected?.surf ?? (selected?.lyraChallenge ? 'lyra' : selected?.glide.exercise);
  const rows = FLIGHT_WORLDS.map(w => {
    const world = REGION_NAMES[w];
    const { primary, brief, color, glyph, drills } = station[w];
    const highlight = w === (selected?.start ?? 'grand_harmonic');
    const launch = (label: string, key?: Drill) => {
      const current = highlight && (key ? drill === key : !drill || drill === 'wave');
      const action = !key ? `data-practice="${w}"` : key === 'crest' || key === 'trough' || key === 'channel' ?
        `data-surf="${key}"` : 'data-' + key;
      return `<button type="button" class="btn-small${current ? ' gold' : ''}" ${action}
        aria-label="${world} · ${label}" aria-describedby="brief-${w}">${label}</button>`;
    };
    const wind = w === 'calibration' ? `<div class="school-wind">
      <label>Crosswind jet <select data-jet aria-label="Crosswind jet">
        ${(['east', 'west', 'light'] as const).map(j => `<option value="${j}"${selected?.glide.jet === j ? ' selected' : ''}>${j === 'light' ? 'Light east' : j === 'west' ? 'West' : 'East'}</option>`).join('')}
      </select></label>
      <label><input type="checkbox" data-short-throw${selected?.glide.preferFine ? ' checked' : ''}> Stardust · O cues</label>
      <details><summary>Measured strokes</summary>
        Use the stick directly or hold the digit in brackets (4–9) and tap a direction. Opposite pressure cancels the stroke.
        For slower strokes in Stardust, select O cues or hold O before a short stroke. Release both keys. Use full travel for the rolling pull.
        If a pitch correction ends in [4], [5] or [6], hold O and that number together, then tap the direction once.
        H, V and D show work from horizontal wind, vertical lift and drag in J/kg.
      </details>
    </div>` : '';
    return `<div class="school-line">
      <span class="school-world" style="color:${color}">
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d="${glyph}"/></svg>${world}
      </span>
      <div class="school-hint" id="brief-${w}">${brief}${wind}</div>
      <div class="school-keys">${launch(primary)}${drills?.map(([key, text]) => launch(text, key)).join('') ?? ''}</div>
    </div>`;
  });
  return `<div class="school-head">Flight school <span>Practice keeps your checkpoint</span></div>${rows.join('')}`;
}

function button(log: RescueLog, direction: Direction) {
  const stamps = checkpoints(log, direction);
  const { world, maneuver, crossing } = leg(direction, stamps.length);
  const gaia = !crossing && maneuver === 'divide';
  const label = stamps.length === FINISH ? 'Fly again' : stamps.length ? 'Launch checkpoint' : 'Launch';
  return `<button type="button" class="btn-small gold" data-rescue="${direction}">
    ${label} ${direction} · ${REGION_NAMES[world]}${gaia ? ' · Ice' : ''}</button>
    ${gaia ? `<button type="button" class="btn-small" data-rescue="${direction}" data-approach="coast">Gaia · Coast</button>` : ''}`;
}

function analysis(tape: Tape, index: number): string {
  const [altitude, speed, seat, reserve, power, range, closure, wake, pitch, roll] = tape.samples[index];
  const time = ((sampleTick(tape, index) - sampleTick(tape)) / 120).toFixed(2);
  const crew = range < 0 ? '' : ` · ${range} m apart · closing ${closure} m/s · wake ${wake} W/kg`;
  const row = tape.samples[index];
  let match = '';
  if (row.length === 14) {
    const [speed, lock, lost, reason] = row.slice(10);
    if (speed >= 0) match = ' · Δv ' + (speed / 100).toFixed(2) + ' m/s';
    if (lost) match += ' · Lost ' + (lost / 120).toFixed(2) + ' s hold';
    if (reason) match += ' · ' + LOCK_LIMITS[reason];
    if (lock > 0) match += ' · Held ' + (lock / 120).toFixed(2) + ' / 5 s';
  }
  const work = row.length === 15 ? row[14] === 0 ? ' · Waiting for idle' :
    ' · ' + ['Idle', 'Glide', 'Last glide', 'Return'][row[14]] +
    ' ' + (row[13] > 0 ? '+' : '') + row[13] + ' J/kg · ' + workSplit(row[10], row[10] + row[11], row[12]) : '';
  const advice = reserve < 30 ? 'Ease off to rebuild support.' :
    wake < 0 ? 'Slide out of the core.' :
    row.length === 14 && row[13] === 3 ? 'Ease rotation before the hold.' :
    row.length === 14 && row[13] === 2 && Math.abs(closure) <= 3 && row[10] > 300 ? 'Check sideways drift. Low closure can hide a fast pass.' :
    tape.world === 'roche_slingshot' && range >= 0 && closure < -3 ? 'Gap opening. Check Closest for the overshoot.' :
    row.length === 14 && row[13] === 1 ? 'Close to station and stay 16–75 m apart.' :
    row.length === 14 && row[11] > 0 ? 'Compare the approach at the start of the hold.' :
    range >= 0 && range < 80 && closure > 3 ? 'Brake sooner on the next pass.' :
    wake > 0 ? 'Rising edge. Compare the pitch and bank here.' : 'Compare speed against height as you ease the throttle.';
  return `${time} s · ${altitude} m · ${speed} m/s · peak ${(seat / 10).toFixed(1)} g · ${reserve}% reserve${crew}${match}
    · power ${power}% · pitch ${pitch}% · roll ${roll}%${work} · ${advice}`;
}

const takeNames: Record<Maneuver, string> = {
  soar: 'Shear return', recorder: 'Recorder', match: 'Lock', lift: 'Dust column', exchange: 'Mist',
  divide: 'Divide', home: 'Salute', depart: 'Departure', follow: 'Mist', receive: 'Dust column',
  drift: 'Drift', lagoon: 'Lagoon', return: 'Salute',
};

interface Take {
  label: string;
  tape: Tape;
  caption: string;
  plot?: Plot;
  live?: boolean;
  attempt?: Attempt;
  pinned?: boolean;
}

function pinnedTake({ tape, direction, index }: Attempt): Take {
  const label = direction === 'practice' ? 'Practice' : direction === 'rescue' ? 'Rescue' : 'Reverse';
  const course = direction !== 'practice' ? leg(direction, index) : undefined;
  const caption = !course ? station[tape.world].brief : course.crossing ?
    'Crossing to ' + REGION_NAMES[course.destination] : BRIEFING[course.maneuver];
  return { label: 'Reference · ' + label + ' · ' + REGION_NAMES[tape.world], tape, caption, pinned: true };
}

function takes(log: RescueLog, active?: ChorusFlight) {
  const list: Take[] = [];
  const current = active?.tape.snapshot(true);
  if (current && (current.samples.length > 1 || !log.tape)) {
    const live: Take = { label: 'Current flight', tape: current, caption: '', live: true };
    const j = active?.journey;
    if (j && j.stamps.length < FINISH && leg(j.direction, j.stamps.length).world === current.world) {
      live.attempt = { direction: j.direction, index: j.stamps.length, tape: current };
    } else if (active?.mode === 'practice' && active.start === current.world &&
        !active.openWater && !active.surf && !active.lyraChallenge && active.glide.exercise === 'wave') {
      live.attempt = { direction: 'practice', index: FLIGHT_WORLDS.indexOf(current.world), tape: current };
    }
    list.push(live);
  }
  for (const recording of log.archive ?? []) {
    const { direction, index, opening, finish, route } = recording;
    const { maneuver } = leg(direction, index);
    const title = direction === 'rescue' ? 'Rescue' : 'Reverse';
    const label = title + ' · ' + REGION_NAMES[finish.world] + ' · ';
    const caption = dispatch(maneuver, route);
    const name = route ? route === 'pass' ? 'Ice arch' : 'Sea arch' : takeNames[maneuver];
    list.push({ label: label + name, tape: finish, caption, plot: maneuverPlot[maneuver],
      attempt: { direction, index, tape: finish } });
    if (opening) {
      const start = maneuver === 'exchange' ? 'Lead exchange' : 'Wingtip lift';
      list.push({ label: label + start, tape: opening, caption: BRIEFING[maneuver],
        plot: maneuver === 'exchange' ? 'contact' : 'wake', attempt: { direction, index, tape: opening } });
    }
  }
  if (!log.archive?.length && log.tape) list.push({ label: 'Last flight', tape: log.tape, caption: '' });
  if (log.pinnedGlide) list.push({ label: 'Pinned · Crosswind', tape: log.pinnedGlide, caption: '' });
  if (log.attempt) list.push(pinnedTake(log.attempt));
  return list;
}

const plots = {
  shear: [10, 13], losses: [11, 12], energy: [0, 1], dive: [0, 8], contact: [5, 6], wake: [7, 9],
  lift: [0, 7], stick: [8, 9], support: [2, 3], drive: [1, 4],
} as const;
type Plot = keyof typeof plots;
type Channel = (typeof plots)[Plot][number];
const channels = ['Altitude', 'Speed', 'Seat load', 'Reserve', 'Power', 'Range', 'Closing', 'Wake', 'Pitch', 'Roll',
  'Horizontal', 'Vertical', 'Drag', 'Net'];
const units = ['m', 'm/s', 'g', '%', '%', 'm', 'm/s', 'W/kg', '%', '%', 'J/kg', 'J/kg', 'J/kg', 'J/kg'];

const maneuverPlot: Record<Maneuver, Plot> = {
  soar: 'energy', recorder: 'dive', match: 'contact', lift: 'lift', exchange: 'contact', divide: 'energy',
  home: 'wake', depart: 'wake', follow: 'contact', receive: 'lift', drift: 'contact', lagoon: 'dive', return: 'wake',
};

function cursorPosition(tape: Tape, index: number) {
  const end = sampleTick(tape);
  return end ? 100 * sampleTick(tape, index) / end : 100;
}

// Signed quantities share a zero line. Other traces use the actual range
// flown, with a minimum scale so a near-steady 1 m drift looks steady.
function trace(tape: Tape, channel: Channel, sharedPeak: number, reference?: Tape, offset = 0) {
  const signed = channel === 2 || channel >= 6;
  const read = (t: Tape) => t.samples.map(row => (row[channel] ?? 0) / (channel === 2 ? 10 : 1));
  const values = read(tape);
  const other = reference ? read(reference) : [];
  const low = Math.min(...values, ...other);
  const high = Math.max(...values, ...other);
  const peak = Math.ceil(Math.max(sharedPeak, Math.abs(low), Math.abs(high)));
  const floor = signed ? -peak : channel === 3 || channel === 4 ? 0 : Math.floor(low / 5) * 5;
  const ceiling = signed ? peak : channel === 3 || channel === 4 ? 100 : Math.max(floor + 10, Math.ceil(high / 5) * 5);
  const label = channels[channel] + ' ' + floor + '…' + (signed ? '+' : '') + ceiling + ' ' + units[channel];
  const points = values.map((value, i) =>
    `${cursorPosition(tape, i)},${96 - 92 * (value - floor) / (ceiling - floor)}`).join(' ');
  const ghost = reference && other.map((value, i) => {
    const x = 100 * (sampleTick(reference, i) + offset) / sampleTick(tape);
    return x + ',' + (96 - 92 * (value - floor) / (ceiling - floor));
  }).join(' ');
  return { label, points, signed, ghost };
}

function defaultPlot(tape: Tape): Plot {
  if (tape.samples[0].length === 15) return 'shear';
  if (tape.world === 'twin_mirrors') return 'dive';
  if (!tape.samples.some(row => row[5] >= 0)) return 'energy';
  if (tape.world === 'grand_harmonic') return 'wake';
  if (tape.world === 'roche_slingshot' || tape.world === 'velvet_shear') return 'contact';
  if (tape.world === 'calibration') return 'wake';
  return 'energy';
}

type Alignment = 'end' | 'start' | 'off';

function referenceFor(take: Take, reference?: Attempt) {
  const { attempt } = take;
  if (reference && attempt && attempt.direction === reference.direction && attempt.index === reference.index &&
      take.tape !== reference.tape && take.tape.samples.length > 1) return reference.tape;
}

function offset(tape: Tape, reference: Tape, align: Alignment) {
  return align === 'end' ? sampleTick(tape) - sampleTick(reference) : 0;
}

/** Compare observations, never inferred peaks between samples. The final
 * sample can land one tick past a regular interval, so use the real clock. */
function differences(tape: Tape, cursor: number, plot: Plot, reference?: Tape, align: Alignment = 'end') {
  if (!reference || align === 'off') return '';
  const wanted = sampleTick(tape, cursor) - offset(tape, reference, align);
  if (wanted < 0 || wanted > sampleTick(reference)) return 'Outside reference recording.';
  let nearest = 0;
  for (let i = 1; i < reference.samples.length; i++) {
    if (Math.abs(sampleTick(reference, i) - wanted) < Math.abs(sampleTick(reference, nearest) - wanted)) nearest = i;
  }
  const before = reference.samples[nearest];
  const after = tape.samples[cursor];
  const changes = plots[plot].map(channel => {
    const a = after[channel]!;
    const b = before[channel]!;
    if ((channel === 5 || channel === 6) && (after[5] < 0 || before[5] < 0)) return channels[channel] + ' unavailable';
    const show = (n: number) => channel === 2 ? (n / 10).toFixed(1) : String(n);
    return channels[channel] + ' ' + show(b) + ' → ' + show(a) + ' ' + units[channel] +
      ' (' + (a > b ? '+' : '') + show(a - b) + ')';
  });
  if (plot === 'contact' && after.length === 14 && before.length === 14 && before[10] >= 0 && after[10] >= 0) {
    changes.push('Δv ' + (before[10] / 100).toFixed(2) + ' → ' + (after[10] / 100).toFixed(2) + ' m/s');
  }
  const seconds = (sampleTick(reference, nearest) - sampleTick(reference)) / 120;
  return 'Reference ' + seconds.toFixed(2) + ' s → selected · ' + changes.join(' · ');
}

function chart(tape: Tape, plot: Plot, reference?: Tape, align: Alignment = 'end') {
  // Work channels have the same units. Rescaling them independently
  // makes a lossy return look like it kept every joule from the wind.
  const peak = plot === 'shear' || plot === 'losses'
    ? Math.max(1, ...tape.samples.flatMap(row => plots[plot].map(i => Math.abs(row[i] ?? 0)))) : 1;
  const earlier = align === 'off' ? undefined : reference;
  const shift = earlier ? offset(tape, earlier, align) : 0;
  const [gold, cyan] = plots[plot].map(channel => trace(tape, channel, peak, earlier, shift));
  const seconds = (sampleTick(tape) / 120).toFixed(2);
  return `<div class="card-meta"><strong>${gold.label}</strong> · ${cyan.label} · ${seconds} s</div>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${gold.signed || cyan.signed ? '<path d="M0 50H100" stroke="#8397a5" stroke-dasharray="1 1"/>' : ''}
      ${earlier ? `<g stroke-dasharray="4 4" opacity=".7">
        <polyline points="${gold.ghost}" stroke="var(--gold)"/>
        <polyline points="${cyan.ghost}" stroke="var(--cyan)"/>
      </g>` : ''}
      <polyline points="${gold.points}" stroke="var(--gold)"/>
      <polyline points="${cyan.points}" stroke="var(--cyan)"/>
      <line x1="100" x2="100" y1="0" y2="100" stroke="white"/>
    </svg>`;
}

function scope(take: Take, attempt?: Attempt) {
  const reference = referenceFor(take, attempt);
  const { tape, caption } = take;
  const max = tape.samples.length - 1;
  const plot = take.plot ?? defaultPlot(tape);
  const glide = tape.samples[0].length === 15;
  const choices = (Object.keys(plots) as Plot[]).filter(key => {
    if (key === 'shear' || key === 'losses') return glide;
    if (key !== 'contact' && key !== 'wake' && key !== 'lift') return true;
    return key === plot || tape.samples.some(row => row[5] >= 0);
  });
  return `<select aria-label="Graph channels">${choices.map(k =>
      `<option value="${k}" ${plot === k ? 'selected' : ''}>${plots[k].map(i => channels[i]).join(' + ')}</option>`
    ).join('')}</select>
    ${reference ? `<label>Dashed reference
      <select aria-label="Compare attempts" data-align>
        <option value="end">Align stops</option><option value="start">Align first samples</option>
        <option value="off">Hide</option>
      </select></label>` : ''}
    <div class="chorus-graph">${chart(tape, plot, reference)}</div>
    <input type="range" aria-label="Scrub flight tape" min="0" max="${max}" value="${max}" step="1">
    <output>${analysis(tape, max)}</output>
    ${reference ? `<div class="card-meta" data-difference>${differences(tape, max, plot, reference)}</div>` : ''}
    ${take.live && take.attempt && max > 0 ? `<button type="button" class="btn-small" data-pin-attempt>
      ${attempt ? 'Replace reference' : 'Save reference'}</button> Compare this line after a retry.` : ''}
    ${glide ? '<div class="card-meta">H horizontal wind · V vertical wind · D drag. Compare net work at the crest and on return.</div>' : ''}
    ${glide && take.live && tape.samples.some(row => row[14]) ?
      '<button type="button" class="btn-small" data-pin-glide>Pin this glide</button>' : ''}
    <div class="card-meta">${caption}</div>`;
}

function replay(list: Take[], attempt?: Attempt) {
  if (!list.length) return '';
  return `<details class="chorus-tape"><summary>Flight tape · ${list.length} ${list.length === 1 ? 'recording' : 'recordings'}</summary>
    <select aria-label="Choose flight recording">${list.map(t => `<option>${t.label}</option>`).join('')}</select>
    <button type="button" class="btn-small" data-seek="load">Peak g</button>
    <button type="button" class="btn-small" data-seek="speed">Top speed</button>
    <button type="button" class="btn-small" data-seek="wake">Peak wake</button>
    <button type="button" class="btn-small" data-seek="range">Closest</button>
    <button type="button" class="btn-small" data-seek="lost" hidden>Lost hold</button>
    <div class="chorus-scope">${scope(list[0], attempt)}</div>
  </details>`;
}

export function bindReplay(panel: HTMLElement, log: RescueLog, active?: ChorusFlight, save?: () => void) {
  const list = takes(log, active);
  const selector = panel.querySelector<HTMLSelectElement>('.chorus-tape select');
  const display = panel.querySelector<HTMLElement>('.chorus-scope');
  if (!list.length || !selector || !display) return;
  function displayTake(take: Take) {
    const { tape } = take;
    const mark = display!.querySelector<HTMLButtonElement>('[data-pin-attempt]');
    if (mark && take.attempt) {
      const attempt = take.attempt;
      if (log.attempt === attempt) {
        mark.disabled = true;
        mark.textContent = 'Saved';
      }
      mark.onclick = () => {
        log.attempt = attempt;
        save?.();
        const pinned = pinnedTake(attempt);
        const i = list.findIndex(item => item.pinned);
        if (i < 0) {
          list.push(pinned);
          selector!.add(new Option(pinned.label));
          panel.querySelector('.chorus-tape summary')!.textContent = 'Flight tape · ' + list.length + ' recordings';
        } else {
          list[i] = pinned;
          selector!.options[i].textContent = pinned.label;
        }
        display!.innerHTML = scope(take, attempt);
        displayTake(take);
      };
    }
    const pin = display!.querySelector<HTMLButtonElement>('[data-pin-glide]');
    if (pin) {
      if (log.pinnedGlide === tape) {
        pin.disabled = true;
        pin.textContent = 'Pinned';
      } else if (log.pinnedGlide) pin.textContent = 'Replace pinned glide';
      pin.onclick = () => {
        log.pinnedGlide = tape;
        save?.();
        const old = list.find(t => t.label === 'Pinned · Crosswind');
        if (old) old.tape = tape;
        else {
          list.push({ label: 'Pinned · Crosswind', tape, caption: '' });
          selector!.add(new Option('Pinned · Crosswind'));
          const summary = panel.querySelector('.chorus-tape summary')!;
          summary.textContent = 'Flight tape · ' + list.length + ' recordings';
        }
        pin.disabled = true;
        pin.textContent = 'Pinned';
      };
    }
    const slider = display!.querySelector('input')!;
    const output = display!.querySelector('output')!;
    const graph = display!.querySelector<HTMLElement>('.chorus-graph')!;
    const plot = display!.querySelector('select')!;
    const reference = referenceFor(take, log.attempt);
    const compare = display!.querySelector<HTMLSelectElement>('[data-align]');
    const delta = display!.querySelector<HTMLElement>('[data-difference]');
    const alignment = (): Alignment => compare?.value === 'start' ? 'start' : compare?.value === 'off' ? 'off' : 'end';
    let channelPair = take.plot ?? defaultPlot(tape);
    function update() {
      const selected = (Object.keys(plots) as Plot[]).find(k => k === plot.value);
      if (!selected) return;
      channelPair = selected;
      graph.innerHTML = chart(tape, selected, reference, alignment());
      seek(slider.valueAsNumber);
    }
    plot.onchange = update;
    if (compare) compare.onchange = update;
    function seek(index: number) {
      slider.valueAsNumber = index;
      output.textContent = analysis(tape, index);
      if (delta) delta.textContent = differences(tape, index, channelPair, reference, alignment());
      const x = String(cursorPosition(tape, index));
      const cursor = graph.querySelector('line')!;
      cursor.setAttribute('x1', x);
      cursor.setAttribute('x2', x);
    }
    slider.oninput = () => seek(slider.valueAsNumber);
    for (const btn of panel.querySelectorAll<HTMLButtonElement>('.chorus-tape [data-seek]')) {
      if (btn.dataset.seek === 'lost') {
        const lost = tape.samples.map(row => row.length === 14 ? row[12] : 0);
        const longest = Math.max(...lost);
        btn.hidden = longest === 0;
        btn.onclick = () => seek(lost.indexOf(longest));
        continue;
      }
      const channel = btn.dataset.seek === 'load' ? 2 : btn.dataset.seek === 'speed' ? 1 :
        btn.dataset.seek === 'range' ? 5 : 7;
      const values = tape.samples.map(row => channel === 2 ? Math.abs(row[channel]) :
        channel === 5 && row[5] < 0 ? Infinity : row[channel]);
      const peak = channel === 5 ? Math.min(...values) : Math.max(...values);
      btn.hidden = !Number.isFinite(peak) || channel === 7 && peak <= 0;
      btn.onclick = () => seek(values.indexOf(peak));
    }
  }
  selector.onchange = () => {
    const take = list[selector.selectedIndex];
    display.innerHTML = scope(take, log.attempt);
    displayTake(take);
  };
  displayTake(list[0]);
}

export function chorusBoard(chart: FlightChart, log: RescueLog, active?: ChorusFlight): string {
  const ready = supportRating(chart) === 15;
  const unlocked = log.rescue.length === FINISH;
  const direction = active?.journey?.direction ??
    (unlocked && (log.rerun?.reverse || !log.rerun?.rescue) ? 'reverse' : 'rescue');
  const stamps = active?.journey?.stamps ?? checkpoints(log, direction);
  const current = leg(direction, stamps.length);
  const last = stamps.length && stamps.length % 2 ? dispatch(current.maneuver, stamps.at(-1)?.route) : '';
  const title = unlocked ? 'Chorus is home' : 'Bring Chorus Home';
  const next = current.crossing ? `Cross to ${REGION_NAMES[current.destination]} · ${direction === 'reverse' ? '180°' : '000°'}`
    : BRIEFING[current.maneuver];
  return `<section class="expedition chorus-board" aria-label="Bring Chorus Home">
    <div class="expedition-header">
      <div><div class="card-kicker">CHORUS-01 &nbsp; // &nbsp; ${direction.toUpperCase()} &nbsp; · &nbsp; ${stamps.length} / ${FINISH}</div>
      <h3>${title}</h3></div>
      ${ready ? button(log, 'rescue') : '<span class="card-meta">Earn 15 g to launch the rescue</span>'}
      ${unlocked ? button(log, 'reverse') : ''}
    </div>
    <p>${ready ? `${last} <strong>${stamps.length === FINISH ? '' : active?.objective || next}</strong>
      ${current.maneuver === 'divide' && !current.crossing ?
        '<br>Ice arch · 460–620 m for 1 s. Both need 40 hull, over 35% support and enough speed. Sea arch · 120–220 m for 2 s. Stay 15 to under 80 m apart, within 30 m of the same altitude and below 10 m/s relative speed.' : ''}
      <br>Fly each line and crossing. Y retries with current crew and equipment. Checkpoint launches restore saved condition. R requests a vector.` :
      'Velvet lost drive power. Try Lift over Sahara and watch for a wing rock. To earn the cradles, choose Launch from Aurelia in the solo expedition.'}</p>
    ${flightSchool(active)}
    ${replay(takes(log, active), log.attempt)}
  </section>`;
}
