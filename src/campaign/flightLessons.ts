import { createAeroModel } from '../sim/aero';
import { createInitialControlState } from '../sim/controlLaw';
import type { FluidSimEngine } from '../sim/engine';
import { LESSONS, localLesson, type FlightJudge } from '../sim/flightJudge';
import {
  FLIGHT_WORLDS, QUALIFICATIONS, flightOf, nextQualification, supportRating, type FlightChart,
} from '../sim/flightMastery';
import { GravityField } from '../sim/gravity';
import { qFromAxisAngle, vAddScaled, vClone, vNorm, vScale, vec3 } from '../sim/math';
import { resetCarve } from '../sim/propulsion';

export function hangarProgress(chart: FlightChart, inverted: boolean): string {
  const next = nextQualification(chart);
  const up = inverted ? 'W' : 'S';
  const down = inverted ? 'S' : 'W';
  const guide = {
    ridge: `Below the shear, bank with A or D and pull ${up}. Release both. As the load eases, tap N and climb through the bright layer.`,
    breach: `Add power with Shift. Hold ${down} to the splash, then release. Ride 45 m at least 4 m deep. Pull ${up} in the vent plume.`,
    binary: 'Use 3 for orbit view. Steer or hold N briefly inside a moon’s gold ring. Graze the other within 18 seconds and fly clear.',
  };
  return `
    <div class="section-heading">FLIGHT CHART &nbsp; // &nbsp; ${supportRating(chart)} g CRADLE</div>
    <div class="code-callout">
      <div class="card-meta">${chart.discoveries.length}/${FLIGHT_WORLDS.length} DISCOVERIES &nbsp; · &nbsp; ${chart.qualifications.length}/${QUALIFICATIONS.length} QUALIFICATIONS</div>
      ${next ? `<strong>NEXT &nbsp; ${LESSONS[next].title} → ${LESSONS[next].target} g</strong>
        &nbsp; ${guide[next]} Level the wings and hold your heading for a second.<br>
        <kbd>Y</kbd> Retry in the named world. Ratings are optional for travel.`
        : '<strong>All three lines flown.</strong> Short bursts of 15 g support available.'}
      ${chart.qualifications.length ? `<div class="card-meta">PRACTICE &nbsp; ${chart.qualifications.map(line =>
        LESSONS[line].title).join(' &nbsp; / &nbsp; ')} &nbsp; · &nbsp; Press <kbd>Y</kbd> there to fly it again.</div>` : ''}
    </div>`;
}

/** Lead both moving wells without rewinding the world clock or the player's consumables. */
function orbitalApproach(sim: FluidSimEngine) {
  const prediction = new GravityField(sim.gravity.system);
  // A harvested body stays on cooldown for six seconds. Leave a longer run-in
  // after a recent pass, including a margin for entering the shell before its centre.
  const recentPass = sim.encounter.honorEvents.some(event =>
    event.kind === 'orbital_slingshot' && sim.simTime - event.time < 5);
  const lead = recentPass ? 8 : 3;
  prediction.step(sim.simTime + lead);
  const castor = prediction.bodies.find(b => b.id === 'castor_79');
  if (!castor) return;
  const first = vClone(castor.pos);
  // On the long run-in the Drifter reaches Castor later and slower. Aim one
  // second farther along Pollux's orbit to skim its shell clear of the surface.
  const crossing = recentPass ? 9 : 8;
  prediction.step(sim.simTime + lead + crossing);
  const pollux = prediction.bodies.find(b => b.id === 'pollux_79');
  if (!pollux) return;
  // Overlapping shells shorten the hop on either run-in.
  const gap = Math.hypot(pollux.pos.x - first.x, pollux.pos.z - first.z);
  if (gap < castor.periapsisShellRadius + pollux.periapsisShellRadius) {
    prediction.step(sim.simTime + lead + crossing - 1);
  }
  const axis = vNorm(vec3(pollux.pos.x - first.x, 0, pollux.pos.z - first.z));
  const runIn = lead * 125;
  const pos = vAddScaled(first, axis, -runIn);
  pos.x -= axis.z * 52;
  pos.z += axis.x * 52;
  // Mirror the line above Castor when the fast exit rises into high Pollux
  // or a ridge blocks the low approach before the pilot gets a burn cue.
  const lower = castor.orbitCenter.y - 115;
  const upper = castor.orbitCenter.y + 115;
  const highExit = pollux.pos.y > pollux.orbitCenter.y;
  pos.y = !recentPass && highExit ? upper : lower;
  // On a long climb toward high Pollux a low Castor can cross the nose
  // before the burn. Enter above its orbit, leaving room to rise inside
  // the shell instead of climbing past the top of the steering window.
  if (recentPass && highExit && first.y < castor.orbitCenter.y) {
    pos.y = castor.orbitCenter.y + castor.radius;
  }
  for (let d = 0; d <= runIn; d += 25) {
    const floor = sim.terrain.heightAt(pos.x + axis.x * d, pos.z + axis.z * d) + 70;
    if (floor > pos.y) pos.y = Math.max(upper, floor);
  }
  return { pos, vel: vScale(axis, 110) };
}

export function retryApproach(sim: FluidSimEngine, judge: FlightJudge): boolean {
  const p = sim.getPlayer();
  if (!p || p.decohered || p.aero.glocActive || p.aero.glocRecovering ||
      sim.encounter.phase !== 'active') return false;
  const f = flightOf(p);
  const line = localLesson(f, true);
  if (!line || f.transit > 0) return false;

  // Give Stardust less time to pitch into the bed before the splash.
  // The other hulls can use a shallower run-in and a longer decision window.
  const descent = p.tier === 'stardust' ? vec3(0, -7.5, -72) : vec3(0, -4, -62);
  // The quicker rollers need time to unload before they turn inverted.
  // Offset Stardust from the near slope to leave room for a left exit.
  const ridgeStart = p.tier === 'stardust' ? vec3(95, 211, -620) : vec3(72, 208, -620);
  const setup = line === 'binary' ? orbitalApproach(sim) : line === 'breach'
    ? { pos: vec3(0, sim.terrain.waterHeightAt(0, 400) + 4.5, 400), vel: descent }
    : { pos: ridgeStart, vel: vec3(0, 0, p.tier === 'sol_drifter' ? -82 : -62) };
  if (!setup || sim.gravity.sample(setup.pos).dominantBodyDist < 50 ||
      sim.terrain.sample(setup.pos, p.wingspan).agl < (line === 'breach' ? 4 : 12)) return false;

  // Keep the live craft, pilot, charge, support, encounter and chart. A position jump
  // must neither sweep through a gate nor draw a vortex from the previous wing tips.
  p.pos = setup.pos;
  p.prevPos = vClone(p.pos);
  p.vel = setup.vel;
  p.quat = qFromAxisAngle(vec3(0, 1, 0), Math.atan2(-p.vel.x, -p.vel.z));
  p.omega = vec3();
  p._prevLeftTip = p._prevRightTip = null;
  // Clear the abandoned maneuver before solving air trim, including the first
  // frame after a submerged retry. Keep earned momentum and capacitor heat.
  f.medium = 'air';
  f.depthM = 0;
  f.bottomClearanceM = null;
  f.carve = 'ready';
  if (sim.survey) sim.survey.index = 0;
  const prop = p._propulsion;
  if (prop) {
    resetCarve(prop);
    prop._prevBoostRequested = prop.boostActive = false;
    prop.boostLevel = prop.boostThrustFraction = 0;
    prop.whipCarvePulse = prop.whipBonusThrustFraction = 0;
  }
  p.aero.boostActive = p.aero.whipPrimed = false;
  p.aero.boostLevel = 0;
  p.aero.whipCarvePulse = p.aero.soarBoostPulse = p.aero.slingshotPulse = 0;
  const { governorActive, flightLaw, antiIceEnabled } = p.controls;
  p.controls = { ...createInitialControlState(governorActive), flightLaw, antiIceEnabled };
  sim.solveLevelTrim(p, createAeroModel(p.tier));
  sim.resetSlingshotChain();
  judge.reset(f, true);
  return true;
}
