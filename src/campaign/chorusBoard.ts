import { FLIGHT_WORLDS, supportRating, type FlightChart, type FlightWorld } from '../sim/flightMastery';
import type { ChorusFlight } from '../sim/chorus';
import { FINISH, leg, type Direction, type Maneuver, type RescueLog, type Tape } from './rescueLog';
import { BRIEFING, dispatch } from './rescue';
import { REGION_NAMES } from './expedition';
import './chorusBoard.css';

const exercises: Record<FlightWorld, string> = {
  calibration: 'Aurelia · Soar', twin_mirrors: 'Pelagia · Dive', roche_slingshot: 'Orion · Match',
  grand_harmonic: 'Sahara · Lift', velvet_shear: 'Calypso · Lead', free_flight: 'Gaia · Return',
};

function button(log: RescueLog, direction: Direction) {
  const stamps = log[direction];
  const { world, maneuver, crossing } = leg(direction, stamps.length);
  const gaia = !crossing && maneuver === 'divide';
  const label = stamps.length === FINISH ? 'Fly again' : stamps.length ? 'Launch checkpoint' : 'Launch';
  return `<button type="button" class="btn-small gold" data-rescue="${direction}">
    ${label} ${direction} · ${REGION_NAMES[world]}${gaia ? ' · Ice' : ''}</button>
    ${gaia ? `<button type="button" class="btn-small" data-rescue="${direction}" data-approach="coast">Gaia · Coast</button>` : ''}`;
}

function analysis(tape: Tape, index: number): string {
  const [altitude, speed, seat, reserve, power, range, closure, wake, pitch, roll] = tape.samples[index];
  const time = ((index + 1 - tape.samples.length) / 4).toFixed(2);
  const crew = range < 0 ? '' : ` · ${range} m apart · closing ${closure} m/s · wake ${wake} W/kg`;
  const advice = reserve < 30 ? 'Ease off to rebuild support.' :
    wake < 0 ? 'Slide out of the core.' : closure > 8 && range < 80 ? 'Brake sooner on the next pass.' :
    wake > 0 ? 'Rising edge. Compare the pitch and bank here.' : 'Compare speed against height as you ease the throttle.';
  return `${time} s · ${altitude} m · ${speed} m/s · ${(seat / 10).toFixed(1)} g · ${reserve}% reserve${crew}
    · power ${power}% · pitch ${pitch}% · roll ${roll}% · ${advice}`;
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
}

function takes(log: RescueLog, active?: ChorusFlight) {
  const list: Take[] = [];
  const current = active?.tape.snapshot();
  if (current && (current.samples.length > 1 || !log.tape)) {
    list.push({ label: 'Current flight', tape: current, caption: '' });
  }
  for (const recording of log.archive ?? []) {
    const { direction, index, opening, finish, route } = recording;
    const { maneuver } = leg(direction, index);
    const title = direction === 'rescue' ? 'Rescue' : 'Reverse';
    const label = title + ' · ' + REGION_NAMES[finish.world] + ' · ';
    const caption = dispatch(maneuver, route);
    const name = route ? route === 'pass' ? 'Ice arch' : 'Sea arch' : takeNames[maneuver];
    list.push({ label: label + name, tape: finish, caption, plot: maneuverPlot[maneuver] });
    if (opening) {
      const start = maneuver === 'exchange' ? 'Lead exchange' : 'Wingtip lift';
      list.push({ label: label + start, tape: opening, caption: BRIEFING[maneuver],
        plot: maneuver === 'exchange' ? 'contact' : 'wake' });
    }
  }
  if (!log.archive?.length && log.tape) list.push({ label: 'Last flight', tape: log.tape, caption: '' });
  return list;
}

const plots = {
  energy: [0, 1], dive: [0, 8], contact: [5, 6], wake: [7, 9],
  lift: [0, 7], stick: [8, 9], support: [2, 3], drive: [1, 4],
} as const;
type Plot = keyof typeof plots;
type Channel = (typeof plots)[Plot][number];
const channels = ['Altitude', 'Speed', 'Seat load', 'Reserve', 'Power', 'Range', 'Closing', 'Wake', 'Pitch', 'Roll'];
const units = ['m', 'm/s', 'g', '%', '%', 'm', 'm/s', 'W/kg', '%', '%'];

const maneuverPlot: Record<Maneuver, Plot> = {
  soar: 'energy', recorder: 'dive', match: 'contact', lift: 'lift', exchange: 'contact', divide: 'energy',
  home: 'wake', depart: 'wake', follow: 'contact', receive: 'lift', drift: 'contact', lagoon: 'dive', return: 'wake',
};

// Signed quantities share a zero line. Other traces use the actual range
// flown, with a minimum scale so a near-steady 1 m drift looks steady.
function trace(tape: Tape, channel: Channel) {
  const signed = channel === 2 || channel >= 6;
  const values = tape.samples.map(row => row[channel] / (channel === 2 ? 10 : 1));
  const low = Math.min(...values);
  const high = Math.max(...values);
  const peak = Math.ceil(Math.max(1, Math.abs(low), Math.abs(high)));
  const floor = signed ? -peak : channel === 3 || channel === 4 ? 0 : Math.floor(low / 5) * 5;
  const ceiling = signed ? peak : channel === 3 || channel === 4 ? 100 : Math.max(floor + 10, Math.ceil(high / 5) * 5);
  const label = channels[channel] + ' ' + floor + '…' + (signed ? '+' : '') + ceiling + ' ' + units[channel];
  const points = values.map((value, i) =>
    `${100 * i / Math.max(1, values.length - 1)},${96 - 92 * (value - floor) / (ceiling - floor)}`).join(' ');
  return { label, points, signed };
}

function defaultPlot(tape: Tape): Plot {
  if (tape.world === 'twin_mirrors') return 'dive';
  if (tape.world === 'grand_harmonic') return 'wake';
  if (tape.world === 'roche_slingshot' || tape.world === 'velvet_shear') return 'contact';
  if (tape.world === 'calibration' && tape.samples.some(row => row[5] >= 0)) return 'wake';
  return 'energy';
}

function chart(tape: Tape, plot: Plot) {
  const [gold, cyan] = plots[plot].map(channel => trace(tape, channel));
  const seconds = ((tape.samples.length - 1) / 4).toFixed(2);
  return `<div class="card-meta"><strong>${gold.label}</strong> · ${cyan.label} · ${seconds} s</div>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      ${gold.signed || cyan.signed ? '<path d="M0 50H100" stroke="#8397a5" stroke-dasharray="1 1"/>' : ''}
      <polyline points="${gold.points}" stroke="var(--gold)"/>
      <polyline points="${cyan.points}" stroke="var(--cyan)"/>
      <line x1="100" x2="100" y1="0" y2="100" stroke="white"/>
    </svg>`;
}

function scope(take: Take) {
  const { tape, caption } = take;
  const max = tape.samples.length - 1;
  const plot = take.plot ?? defaultPlot(tape);
  const choices = (Object.keys(plots) as Plot[]).filter(key => {
    if (key !== 'contact' && key !== 'wake' && key !== 'lift') return true;
    return key === plot || tape.samples.some(row => row[5] >= 0);
  });
  return `<select aria-label="Graph channels">${choices.map(k =>
      `<option value="${k}" ${plot === k ? 'selected' : ''}>${plots[k].map(i => channels[i]).join(' + ')}</option>`
    ).join('')}</select>
    <div class="chorus-graph">${chart(tape, plot)}</div>
    <input type="range" aria-label="Scrub flight tape" min="0" max="${max}" value="${max}" step="1">
    <output>${analysis(tape, max)}</output>
    <div class="card-meta">${caption}</div>`;
}

function replay(list: Take[]) {
  if (!list.length) return '';
  return `<details class="chorus-tape"><summary>Flight tape · ${list.length} ${list.length === 1 ? 'recording' : 'recordings'}</summary>
    <select aria-label="Choose flight recording">${list.map(t => `<option>${t.label}</option>`).join('')}</select>
    <button type="button" class="btn-small" data-seek="load">Peak g</button>
    <button type="button" class="btn-small" data-seek="speed">Top speed</button>
    <button type="button" class="btn-small" data-seek="wake">Peak wake</button>
    <button type="button" class="btn-small" data-seek="range">Closest</button>
    <div class="chorus-scope">${scope(list[0])}</div>
  </details>`;
}

export function bindReplay(panel: HTMLElement, log: RescueLog, active?: ChorusFlight) {
  const list = takes(log, active);
  const selector = panel.querySelector<HTMLSelectElement>('.chorus-tape select');
  const display = panel.querySelector<HTMLElement>('.chorus-scope');
  if (!list.length || !selector || !display) return;
  function displayTake(take: Take) {
    const { tape } = take;
    const slider = display!.querySelector('input')!;
    const output = display!.querySelector('output')!;
    const graph = display!.querySelector<HTMLElement>('.chorus-graph')!;
    const plot = display!.querySelector('select')!;
    plot.onchange = () => {
      const selected = (Object.keys(plots) as Plot[]).find(k => k === plot.value);
      if (!selected) return;
      graph.innerHTML = chart(tape, selected);
      seek(slider.valueAsNumber);
    };
    function seek(index: number) {
      slider.valueAsNumber = index;
      output.textContent = analysis(tape, index);
      const x = String(index * 100 / Math.max(1, tape.samples.length - 1));
      const cursor = graph.querySelector('line')!;
      cursor.setAttribute('x1', x);
      cursor.setAttribute('x2', x);
    }
    slider.oninput = () => seek(slider.valueAsNumber);
    for (const btn of panel.querySelectorAll<HTMLButtonElement>('.chorus-tape [data-seek]')) {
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
    display.innerHTML = scope(take);
    displayTake(take);
  };
  displayTake(list[0]);
}

export function chorusBoard(chart: FlightChart, log: RescueLog, active?: ChorusFlight): string {
  const ready = supportRating(chart) === 15;
  const unlocked = log.rescue.length === FINISH;
  const direction = active?.journey?.direction ?? (unlocked ? 'reverse' : 'rescue');
  const stamps = active?.journey?.stamps ?? log[direction];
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
        '<br>Ice arch · 460–620 m for 1 s. Both need 40 hull, over 35% support and enough speed. Sea arch · 120–220 m for 2 s. Match height and speed, 15–80 m apart.' : ''}
      <br>Fly each line and crossing. Y retries with current crew and equipment. Checkpoint launches restore saved condition. R requests a vector.` :
      'Velvet lost her drive. Try Sahara first. Ease one wingspan sideways and watch her rise in the mirror.'}</p>
    <div class="card-meta">PRACTICE &nbsp; // &nbsp; Each launch starts a separate flight</div>
    <div class="expedition-header">
    ${FLIGHT_WORLDS.map(w => `<button type="button" class="btn-small ${w === (active?.start ?? 'grand_harmonic') ? 'gold' : ''}"
      data-practice="${w}">${exercises[w]}</button>`).join('')}
    </div>
    ${replay(takes(log, active))}
  </section>`;
}
