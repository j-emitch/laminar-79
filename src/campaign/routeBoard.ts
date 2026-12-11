import './routeBoard.css';
import type { FluidSimEngine } from '../sim/engine';
import { adjacentWorld, FLIGHT_WORLDS, flightOf, type FlightState } from '../sim/flightMastery';
import { PASSAGE_LENGTH, SPACE_ALTITUDE } from '../sim/passage';
import { SURVEY_LINES } from '../sim/worldSurvey';
import { REGION_NAMES } from './expedition';

export function routeBoard(f: FlightState): string {
  const current = f.expedition ? f.world : FLIGHT_WORLDS[0];
  const count = f.chart.discoveries.length;
  return `
    <section class="expedition" aria-label="Six-world expedition">
      <div class="expedition-header">
        <div>
          <div class="card-kicker">EXPEDITION &nbsp; // &nbsp; ${count} / ${FLIGHT_WORLDS.length} CHARTED</div>
          <h3>${f.expedition ? REGION_NAMES[current] + ' · ' : ''}Six worlds, one flight</h3>
        </div>
        <button type="button" class="btn-small gold" data-expedition>${f.expedition ? 'RESUME EXPEDITION' : 'LAUNCH FROM AURELIA'}</button>
      </div>
      <ol>${FLIGHT_WORLDS.map(w => `<li ${w === current ? 'aria-current="step"' : ''}>
        ${REGION_NAMES[w]}${f.chart.discoveries.includes(w) ? ' ✓' : ''}</li>`).join('')}</ol>
      <p>Climb above ${SPACE_ALTITUDE.toLocaleString('en-US')} m at full power. Fly ${PASSAGE_LENGTH} m
        <strong>north to ${REGION_NAMES[adjacentWorld(current, 1)]}</strong> or
        <strong>south to ${REGION_NAMES[adjacentWorld(current, -1)]}</strong>.
        Lower the nose to cross. Turn east or west to break away.</p>
      <div class="card-meta">[R] GET BEARING &nbsp; // &nbsp; ${SURVEY_LINES[current]}</div>
    </section>`;
}

export function expeditionVector(sim: FluidSimEngine): string {
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  if (sim.passage.inbound) return `${REGION_NAMES[f.world]} · Descend below 850 m to reopen both routes.`;
  if (f.destination) {
    const cue = f.transit >= 0.99 ? 'Ease nose down to cross.' : 'Hold course. Dip as the planet grows.';
    return `${REGION_NAMES[f.destination]} · ${cue} Turn east or west to abort.`;
  }
  if (player.pos.y >= 760) {
    return `Above ${SPACE_ALTITUDE} m · 000° ${REGION_NAMES[adjacentWorld(f.world, 1)]} · 180° ${REGION_NAMES[adjacentWorld(f.world, -1)]} · Level out at full power.`;
  }
  const survey = sim.survey!;
  if (!survey.available) return 'Binary saddle · Watch for the violet pocket as Castor and Pollux converge.';
  const target = survey.target;
  const dx = target.x - player.pos.x;
  const dz = target.z - player.pos.z;
  const degrees = (Math.round(Math.atan2(dx, -dz) * 180 / Math.PI) + 360) % 360;
  const height = f.world === 'twin_mirrors'
    ? `${Math.round(sim.terrain.waterHeightAt(target.x, target.z) - target.y)} m deep`
    : `${Math.round(target.y)} m altitude`;
  return `${SURVEY_LINES[f.world]} · ${String(degrees).padStart(3, '0')}° · ${Math.round(Math.hypot(dx, dz))} m · ${height}`;
}
