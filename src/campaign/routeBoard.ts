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
        <button type="button" class="btn-small gold" data-expedition>${f.expedition && !f.chorus ? 'RESUME EXPEDITION' : 'LAUNCH FROM AURELIA'}</button>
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
  const orbit = f.chorus;
  if (f.world === 'roche_slingshot' && orbit && !orbit.joined) {
    if (!Number.isFinite(orbit.range)) return 'Hold SPACE for jets · Shift / X forward and reverse · Q / E slide · Pitch to lift or sink';
    if (orbit.lyraClearance < 185) {
      const bend = Math.hypot(orbit.gravityDrift.x, orbit.gravityDrift.z);
      const clearance = Math.max(0, Math.round(orbit.lyraClearance));
      return `LYRA · ${clearance} m clear in ${orbit.lyraIn.toFixed(1)} s · Bend ${bend.toFixed(1)} m/s · ${orbit.orbitCue}`;
    }
    const pass = Math.round(orbit.missM) + ' m in ' + orbit.interceptSec.toFixed(1) + ' s';
    return `${orbit.orbitCue} · ${Math.round(orbit.range)} m · Closing ${orbit.closing.toFixed(1)} m/s · Pass ${pass}`;
  }
  if (sim.passage.inbound) return `${REGION_NAMES[f.world]} · Descend below 850 m to reopen both routes.`;
  if (f.destination) {
    const cue = f.transit >= 0.99 ? 'Ease nose down to cross.' : 'Hold course. Dip as the planet grows.';
    return `${REGION_NAMES[f.destination]} · ${cue} Turn east or west to abort.`;
  }
  if (player.pos.y >= 760) {
    return `Above ${SPACE_ALTITUDE} m · 000° ${REGION_NAMES[adjacentWorld(f.world, 1)]} · 180° ${REGION_NAMES[adjacentWorld(f.world, -1)]} · Level out at full power.`;
  }
  const c = f.chorus;
  if (c) {
    const cue = c.objective || c.pilotCue || c.orbitCue || c.oceanCue || c.energyCue;
    if (cue) return cue;
    if (Number.isFinite(c.range)) {
      return `CHORUS · ${Math.round(c.range)} m · ${Math.round(Math.abs(c.right))} m ${c.right < 0 ? 'left' : 'right'} · ${Math.round(c.above)} m vertical`;
    }
  }
  const survey = sim.survey!;
  const opensAt = survey.binary?.opensAt;
  if (!survey.available && opensAt === undefined) return 'Binary saddle · Watch for the violet pocket below the moons.';
  const target = survey.target;
  const dx = target.x - player.pos.x;
  const dz = target.z - player.pos.z;
  const degrees = (Math.round(Math.atan2(dx, -dz) * 180 / Math.PI) + 360) % 360;
  const height = f.world === 'twin_mirrors'
    ? `${Math.round(sim.terrain.waterHeightAt(target.x, target.z) - target.y)} m deep`
    : `${Math.round(target.y)} m altitude`;
  // Put direction, range and height together on the first radio page.
  const bearing = `${String(degrees).padStart(3, '0')}° · ${Math.round(Math.hypot(dx, dz))} m · ${height}`;
  if (opensAt !== undefined) {
    return `${bearing} · Saddle in ~${Math.ceil(opensAt - sim.simTime)} s · Wait for violet`;
  }
  const cue = {
    calibration: 'Ride the east plume',
    twin_mirrors: survey.index ? 'Follow the current to the vent' : 'Enter the channel northbound',
    roche_slingshot: 'Saddle open · Fly through violet',
    grand_harmonic: 'Ride the dust spiral',
    velvet_shear: 'Skim under the mist bridge',
    free_flight: ['Alpine · Enter southbound', 'Continue south to the forest', 'Descend toward the ocean'][survey.index],
  };
  return `${bearing} · ${cue[f.world]}`;
}
