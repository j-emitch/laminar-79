import './routeBoard.css';
import type { FluidSimEngine } from '../sim/engine';
import { adjacentWorld, FLIGHT_WORLDS, flightOf, type FlightState, type FlightWorld } from '../sim/flightMastery';
import { computeWorldAtmosphereProfile, PASSAGE_LENGTH, SPACE_ALTITUDE } from '../sim/passage';
import { SURVEY_LINES } from '../sim/worldSurvey';
import { REGION_NAMES } from './expedition';

export function routeBoard(f: FlightState): string {
  const current = f.expedition ? f.world : FLIGHT_WORLDS[0];
  const count = f.chart.discoveries.length;
  const karman = Math.round(f.karmanAltitudeM ?? SPACE_ALTITUDE);
  return `
    <section class="expedition" aria-label="Eight-world expedition">
      <div class="expedition-header">
        <div>
          <div class="card-kicker">EXPEDITION &nbsp; // &nbsp; ${count} / ${FLIGHT_WORLDS.length} CHARTED</div>
          <h3>${f.expedition ? REGION_NAMES[current] + ' · ' : ''}Eight worlds, one flight</h3>
        </div>
        <button type="button" class="btn-small gold" data-expedition>${f.expedition ? 'RESUME EXPEDITION' : 'LAUNCH FROM AURELIA'}</button>
      </div>
      <ol>${FLIGHT_WORLDS.map(w => `<li ${w === current ? 'aria-current="step"' : ''}>
        ${REGION_NAMES[w]}${f.chart.discoveries.includes(w) ? ' ✓' : ''}</li>`).join('')}</ol>
      <p>Climb above ${karman.toLocaleString('en-US')} m at full power. Cycle beacon with <kbd>[</kbd> / <kbd>]</kbd>.
        Fly ${PASSAGE_LENGTH} m <strong>north to ${REGION_NAMES[adjacentWorld(current, 1)]}</strong>,
        <strong>south to ${REGION_NAMES[adjacentWorld(current, -1)]}</strong>, or align on any orbital beacon.
        Lower the nose to cross. Turn away to break off.</p>
      <div class="card-meta">[R] GET BEARING &nbsp; // &nbsp; ${SURVEY_LINES[current]}</div>
    </section>`;
}

export function expeditionVector(sim: FluidSimEngine): string {
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  const profile = computeWorldAtmosphereProfile(sim.gravity.system);
  const rearmAlt = Math.round(profile.karmanAltitudeM * (850 / SPACE_ALTITUDE));
  if (sim.passage.inbound) return `${REGION_NAMES[f.world]} · Descend below ${rearmAlt} m to reopen orbital routes.`;
  if (f.destination) {
    const cue = f.transit >= 0.99 ? 'Ease nose down to cross.' : 'Hold course. Dip as the planet grows.';
    return `${REGION_NAMES[f.destination]} · ${cue} Turn away to abort.`;
  }
  if (player.pos.y >= profile.breakoutStartM) {
    if (f.targetWorld && f.targetWorld !== f.world) {
      return `Above ${profile.karmanAltitudeM} m · Target ${REGION_NAMES[f.targetWorld]} · [ / ] cycle beacon · Full power.`;
    }
    return `Above ${profile.karmanAltitudeM} m · 000° ${REGION_NAMES[adjacentWorld(f.world, 1)]} · 180° ${REGION_NAMES[adjacentWorld(f.world, -1)]} · [ / ] beacon.`;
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
  const cue: Record<FlightWorld, string> = {
    calibration: 'Ride the east plume',
    twin_mirrors: survey.index ? 'Follow the current to the vent' : 'Enter the channel northbound',
    roche_slingshot: 'Saddle open · Fly through violet',
    grand_harmonic: 'Ride the dust spiral',
    velvet_shear: 'Skim under the mist bridge',
    vulcan_caldera: 'Ride the caldera plume',
    borealis_fjord: 'Skim north under ice arch',
    free_flight: ['Alpine · Enter southbound', 'Continue south to the forest', 'Descend toward the ocean'][survey.index],
  };
  return `${bearing} · ${cue[f.world]}`;
}
