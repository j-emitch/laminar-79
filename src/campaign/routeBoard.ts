import './routeBoard.css';
import { BRIEFING } from './rescue';
import type { FluidSimEngine } from '../sim/engine';
import { adjacentWorld, FLIGHT_WORLDS, flightOf, type FlightState, type FlightWorld } from '../sim/flightMastery';
import {
  classifyAtmosphereLayer,
  computeBreakoutDeltaVRemaining,
  computeWorldAtmosphereProfile,
  evaluateEntryCorridor,
  PASSAGE_LENGTH,
  SPACE_ALTITUDE,
  type AtmosphereLayer,
  type EntryCorridorStatus,
} from '../sim/passage';
import { SURVEY_LINES } from '../sim/worldSurvey';
import { region, REGION_NAMES } from './expedition';

function shortAtmosphereLayer(layer: AtmosphereLayer): string {
  switch (layer) {
    case 'TROPOSPHERE': return 'TROPO';
    case 'STRATOSPHERE': return 'STRATO';
    case 'MESOSPHERE': return 'MESO';
    case 'EXOSPHERE': return 'EXO';
  }
}

export interface RouteBoardLiveTelemetry {
  atmosphereLayer?: AtmosphereLayer;
  deltaVMs?: number;
  entryCorridor?: EntryCorridorStatus;
  inActiveSession?: boolean;
}

export function routeBoard(f: FlightState, live?: RouteBoardLiveTelemetry): string {
  const current = f.expedition ? f.world : FLIGHT_WORLDS[0];
  const count = f.chart.discoveries.length;
  const profile = computeWorldAtmosphereProfile(region(current).planetarySystem);
  const karman = Math.round(f.karmanAltitudeM ?? profile.karmanAltitudeM ?? SPACE_ALTITUDE);
  const targetBadge =
    f.targetWorld && f.targetWorld !== current
      ? ` &nbsp; · &nbsp; LOCK: ${REGION_NAMES[f.targetWorld].toUpperCase()}`
      : '';
  const liveParts: string[] = [`KARMAN ${karman.toLocaleString('en-US')} m`];
  if (live?.atmosphereLayer) liveParts.push(live.atmosphereLayer);
  if (typeof live?.deltaVMs === 'number' && Number.isFinite(live.deltaVMs) && live.deltaVMs > 0) {
    liveParts.push(`ΔV ${Math.round(live.deltaVMs)} m/s`);
  }
  if (live?.entryCorridor && (f.reentryHeat ?? 0) > 0.08) {
    liveParts.push(`${live.entryCorridor} ENTRY`);
  }
  const expeditionBtnLabel = f.expedition
    ? live?.inActiveSession === false
      ? 'LAUNCH EXPEDITION'
      : 'RESUME EXPEDITION'
    : 'LAUNCH FROM AURELIA';
  return `
    <section class="expedition" aria-label="Eight-world expedition">
      <div class="expedition-header">
        <div>
          <div class="card-kicker">EXPEDITION &nbsp; // &nbsp; ${count} / ${FLIGHT_WORLDS.length} CHARTED${targetBadge}</div>
          <h3>${f.expedition ? REGION_NAMES[current] + ' · ' : ''}Eight worlds, one flight</h3>
        </div>
        <button type="button" class="btn-small gold" data-expedition>${f.chorus ? 'LAUNCH FROM AURELIA' : expeditionBtnLabel}</button>
      </div>
      <ol>${FLIGHT_WORLDS.map(w => `<li ${w === current ? 'aria-current="step"' : ''}>
        ${REGION_NAMES[w]}${f.chart.discoveries.includes(w) ? ' ✓' : ''}</li>`).join('')}</ol>
      <p>Climb above ${karman.toLocaleString('en-US')} m at full power. Lock any of the 8 worlds with <kbd>[</kbd> / <kbd>]</kbd>.
        Fly ${PASSAGE_LENGTH} m <strong>north to ${REGION_NAMES[adjacentWorld(current, 1)]}</strong>,
        <strong>south to ${REGION_NAMES[adjacentWorld(current, -1)]}</strong>, or align on any orbital beacon.
        Lower the nose to cross. Turn away to break off.</p>
      <div class="card-meta">${liveParts.join(' &nbsp; · &nbsp; ')}</div>
      <div class="card-meta">[R] GET BEARING &nbsp; // &nbsp; ${SURVEY_LINES[current]}</div>
    </section>`;
}

export function expeditionVector(sim: FluidSimEngine): string {
  const player = sim.getPlayer()!;
  const f = flightOf(player);
  const orbit = f.chorus;
  if (f.world === 'roche_slingshot' && orbit?.journey?.awaitingDrift) return BRIEFING.drift;
  if (orbit?.orbitReport) return `${orbit.orbitCue} · ${orbit.orbitReport}`;
  if (f.world === 'roche_slingshot' && orbit && !orbit.joined) {
    return 'Hold SPACE for jets · Shift / X forward and reverse · Q / E slide · Pitch to lift or sink';
  }
  const profile = computeWorldAtmosphereProfile(sim.gravity.system);
  const karman = Math.round(profile.karmanAltitudeM);
  const rearmAlt = Math.round(profile.karmanAltitudeM * (850 / SPACE_ALTITUDE));
  const layer = player.aero.atmosphereLayer ?? classifyAtmosphereLayer(player.pos.y, profile);
  const shortLayer = shortAtmosphereLayer(layer);
  const speed = player.aero.airspeed || Math.hypot(player.vel.x, player.vel.y, player.vel.z);
  const reentryHeat = player.aero.reentryHeatFactor ?? f.reentryHeat ?? 0;
  const dvRemaining = Math.round(
    player.aero.breakoutDeltaVMs ??
      computeBreakoutDeltaVRemaining(player.pos.y, speed, player.vel.y, profile)
  );
  const corridor =
    player.aero.entryCorridor ?? evaluateEntryCorridor(player.vel.y, speed, reentryHeat);
  const inReentry =
    (sim.passage.inbound || player.vel.y < -8 || reentryHeat > 0.12) &&
    player.pos.y >= profile.breakoutStartM * 0.55 &&
    player.pos.y <= profile.karmanAltitudeM * 1.45;
  const isClimbing = !sim.passage.inbound && player.vel.y > 4 && player.pos.y < profile.karmanAltitudeM;

  if (sim.passage.inbound) {
    const entryTag = inReentry ? ` · ${corridor} entry` : '';
    return `${REGION_NAMES[f.world]} · Descend below ${rearmAlt} m · ${layer} · K ${karman} m${entryTag}`;
  }
  if (f.destination) {
    const cue = f.transit >= 0.99 ? 'Ease nose down to cross.' : 'Hold course. Turn away aborts.';
    return `${REGION_NAMES[f.destination]} · ${shortLayer} · K ${karman}m · ${cue}`;
  }
  if (player.pos.y >= profile.breakoutStartM) {
    const north = REGION_NAMES[adjacentWorld(f.world, 1)];
    const south = REGION_NAMES[adjacentWorld(f.world, -1)];
    if (f.targetWorld && f.targetWorld !== f.world) {
      const target = REGION_NAMES[f.targetWorld];
      if (isClimbing && dvRemaining > 0) {
        return `${shortLayer} · K ${karman}m · ΔV ${dvRemaining} · Lock ${target} · [/] cycle`;
      }
      if (inReentry) {
        return `${shortLayer} · K ${karman}m · ${corridor} entry · ${target} · [/]`;
      }
      return `${layer} · K ${karman}m · Target ${target} · [/] lock`;
    }
    if (isClimbing && dvRemaining > 0) {
      return `${shortLayer} · K ${karman}m · ΔV ${dvRemaining} m/s · N:${north} S:${south} · [/]`;
    }
    if (inReentry) {
      return `${shortLayer} · K ${karman}m · ${corridor} entry · 000° ${north} · [/]`;
    }
    return `${shortLayer} · K ${karman}m · 000° ${north} · 180° ${south} · [/] lock`;
  }
  const c = f.chorus;
  if (c) {
    const cue = c.objective || c.pilotCue || c.orbitCue || c.oceanCue || c.energyCue;
    if (cue) return cue;
    if (Number.isFinite(c.range)) {
      return `VELVET · ${Math.round(c.range)} m · ${Math.round(Math.abs(c.right))} m ${c.right < 0 ? 'left' : 'right'} · ${Math.round(c.above)} m vertical`;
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
  if (inReentry && reentryHeat > 0.12) {
    return `${bearing} · ${shortLayer} · ${corridor} entry`;
  }
  if (isClimbing && dvRemaining > 0 && (player.pos.y >= profile.breakoutStartM * 0.55 || player.vel.y > 14)) {
    return `${bearing} · ${shortLayer} · ΔV ${dvRemaining} m/s · K ${karman}m`;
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
