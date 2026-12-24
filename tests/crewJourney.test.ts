import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultDossier, hydrateChart, loadDossier, saveDossier } from '../src/ai/dossier';
import { crewApproach, positionCrew, prepareCrew } from '../src/campaign/crewLaunch';
import { region, transfer } from '../src/campaign/expedition';
import { launchRescue, reportJourney } from '../src/campaign/rescue';
import { FINISH, leg, type Direction } from '../src/campaign/rescueLog';
import { chorusInputs, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { bodyAxes } from '../src/sim/math';
import type { RawKeyState } from '../src/sim/types';

afterEach(() => vi.unstubAllGlobals());

/** Closed-loop flight card. Only the pilot controls change during flight.
 * A new simulator reads the v1 save on every departure. */
function fly(direction: Direction, index: number) {
  const dossier = loadDossier();
  const current = leg(direction, index);
  const c = launchRescue(dossier.chart, dossier.chorus, direction)!;
  const sim = new FluidSimEngine(1979);
  const { enc, playerTier } = crewApproach(region(current.world), c, 'sol_drifter');
  const spawns: CraftSpawnConfig[] = [{
    id: 'player', isPlayer: true, name: 'Operator', tier: playerTier, upgrades: dossier.upgrades,
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, harmony: 100, autoTrim: true,
  }];
  positionCrew(enc, c, spawns);
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns });
  hydrateChart(sim.getPlayer()!, enc.id, dossier).chorus = c;
  prepareCrew(sim, c);
  const returning = direction === 'reverse';
  let turning = false;
  let descending = false;
  let pull = Infinity;
  let shallowTicks = 0;

  function steer(i: number): Partial<RawKeyState> {
    const p = sim.getPlayer()!;
    const { forward, right } = bodyAxes(p.quat);
    const bank = right.y + p.omega.z * 0.25;
    const drift = forward.x - p.omega.y * 0.25;
    const trim = (pitch: number, heading = 0, fine = false) => {
      const error = pitch - forward.y - (p.pos.y < 1100 ? fine ? 0.42 : 0.48 : 0.2) * p.omega.x;
      const tolerance = fine ? 0.03 : 0.07;
      const lateral = fine ? 0.04 : 0.07;
      return {
        pitchDown: error < -tolerance, pitchUp: error > tolerance,
        rollRight: bank > lateral, rollLeft: bank < -lateral,
        yawRight: drift < heading - lateral, yawLeft: drift > heading + lateral,
      };
    };
    const throttle = (target: number, tolerance = 0.005) => ({
      throttleUp: p.controls.throttleLever! < target - tolerance,
      throttleDown: p.controls.throttleLever! > target + tolerance,
    });
    const rock = { rollLeft: i < 25 || i >= 75 && i < 100, rollRight: i >= 25 && i < 75 };
    if (current.crossing) {
      if (returning) {
        // Turn in vacuum and let the slower pilot regroup before the dip.
        if (p.pos.y >= 1575) turning = true;
        const error = Math.atan2(forward.x, forward.z) + p.omega.y * 0.3;
        const dip = turning && Math.abs(error) < 0.1 && c.range < 100 &&
          c.relativeSpeed < 12 && p.flight!.transit > 0.98;
        const pitch = !turning ? 0.33 : dip ? -0.25 : 0.045;
        const input = trim(pitch);
        const correction = pitch - forward.y - (p.pos.y < 1100 ? 0.42 : 0.2) * p.omega.x;
        return {
          ...input, ...throttle(turning ? 0.39 : 0.6, turning ? 0.01 : 0.005),
          rollRight: bank > 0.04, rollLeft: bank < -0.04,
          pitchDown: correction < -0.07, pitchUp: correction > 0.07,
          yawRight: turning ? error > 0.05 : drift < -0.04,
          yawLeft: turning ? error < -0.05 : drift > 0.04,
        };
      }
      if (c.start === 'roche_slingshot') return { throttleUp: true, pitchDown: i >= 1800 && i < 1848 };
      if (p.pos.y > 1500) descending = true;
      return { ...trim(descending ? -0.22 : c.joined ? 0.33 : 0.38),
        ...throttle(c.joined ? 0.6 : 1), boost: !c.joined && i > 10 && i < 260 };
    }
    switch (current.maneuver) {
      case 'soar':
        return { throttleCut: i === 0, pitchUp: i >= 410 && i < 445, pitchDown: i >= 645 && i < 687 };
      case 'recorder':
        if (p.pos.z <= 135) pull = Math.min(pull, i);
        return { throttleUp: i >= 18 && i < 101, pitchDown: i >= 18 && i < 65, pitchUp: i >= pull && i < pull + 85 };
      case 'match':
        return { signature: true, throttleDown: i >= 1140 && i < 1200 };
      case 'lift': case 'receive':
        return { rollRight: i < (returning ? 20 : 45), rollLeft: i >= 740 && i < (returning ? 788 : 795),
          pitchUp: i >= 3050 && i < 3062 };
      case 'exchange': case 'follow': {
        if (i < 1500) return returning ? {} : { ...rock, throttleUp: i >= 960 && i < 978 };
        const column = Math.max(-0.22, Math.min(0.22, (sim.survey!.target.x - p.pos.x) * 0.003));
        return { ...trim(Math.max(-0.21, (175 - p.pos.y) * 0.004), column, true), throttleDown: i >= 1600 && i < 1620 };
      }
      case 'divide':
        return { pitchUp: i < 75, pitchDown: i >= 860 && i < 930, throttleUp: i >= 700 && i < 742 };
      case 'lagoon':
        return trim(Math.max(-0.15, Math.min(0.12, (155 - p.pos.y) * 0.005)), 0, true);
      case 'drift':
        return { throttleCut: i === 3 };
      case 'depart': case 'return': case 'home':
        return rock;
    }
  }

  for (let i = 0; i < (current.crossing ? 15000 : 6000); i++) {
    const player = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, ...steer(i) };
    if (sim.getPlayer()!.flight!.transit === 1) expect(transfer(sim)?.id).toBe(current.destination);
    const inputs = { player };
    chorusInputs(sim, inputs);
    chorusStep(sim, sim.step(inputs));
    if (current.maneuver === 'lagoon' && !current.crossing) {
      // Check the actual terrain independently of the campaign observer.
      const throughAtoll = sim.aircraft.length === 2 && sim.aircraft.every(a => {
        const { x, y, z } = a.pos;
        const depth = sim.terrain.waterHeightAt(x, z) - sim.terrain.heightAt(x, z);
        return Math.hypot(x - 35, z + 380) <= 180 && depth >= 2 && depth <= 16 && y > 100 && y < 220;
      });
      shallowTicks = throughAtoll ? shallowTicks + 1 : 0;
    }
    if (!reportJourney(c, dossier.chorus)) continue;
    if (current.mark === 'lagoon') expect(shallowTicks).toBeGreaterThanOrEqual(120);
    saveDossier(dossier);
    const earned = loadDossier().chorus[direction];
    expect(earned).toHaveLength(index + 1);
    expect(earned[index].mark).toBe(current.mark);
    if (current.crossing && current.paired) expect(c.pairedTransfers).toBe(1);
    if (current.paired) expect(earned[index].wing?.harmony).toBeGreaterThan(0);
    return;
  }
  throw new Error(direction + ' ' + current.mark + ' failed at ' + c.objective + ', separation ' + c.range);
}

it('flies both stock expeditions with 26 real maneuvers, transfers and v1 save reloads', () => {
  let raw: string | null = null;
  vi.stubGlobal('localStorage', {
    getItem: () => raw, setItem: (_: string, value: string) => { raw = value; },
  });
  const dossier = createDefaultDossier();
  dossier.chart.qualifications = ['ridge', 'breach', 'binary'];
  saveDossier(dossier);
  for (const direction of ['rescue', 'reverse'] as const) {
    for (let i = 0; i < FINISH; i++) fly(direction, i);
  }
  const finished = loadDossier();
  expect(finished.chorus.rescue.at(-1)?.mark).toBe('home');
  expect(finished.chorus.reverse.at(-1)?.mark).toBe('return');
  expect(finished.chart.qualifications).toEqual(dossier.chart.qualifications);
  expect(finished.chart.discoveries).toEqual(dossier.chart.discoveries);
  expect(finished.upgrades).toEqual(dossier.upgrades);
}, 180_000);
