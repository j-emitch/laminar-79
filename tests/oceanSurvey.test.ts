import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { ChorusFlight, chorusStep } from '../src/sim/chorus';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine, FIXED_DT, type CraftSpawnConfig } from '../src/sim/engine';
import { recorderApproach } from '../src/sim/recorder';

it.each(['practice', 'rescue', 'reverse', 'solo'] as const)(
  'keeps the submerged chart in solo flight on the same shifted %s course', mode => {
    const sim = new FluidSimEngine(1979), world = region('twin_mirrors');
    const spawn: CraftSpawnConfig = {
      id: 'p', tier: 'sol_drifter', name: 'Pilot', isPlayer: true, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
      upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    };
    recorderApproach(spawn, world.terrainConfig.waterLevel!);
    spawn.pos.x += 1.5;
    spawn.vel.z -= 1;
    sim.initWorld({ ...world, encounterId: world.id, expedition: true, spawns: [spawn] });
    sim.tickCount = 65;
    sim.simTime = sim.tickCount * FIXED_DT;
    const f = sim.getPlayer()!.flight!;
    if (mode !== 'solo') f.chorus = new ChorusFlight(mode, 'twin_mirrors');
    const marks = [sim.survey!.index];
    for (let i = 1; i <= 590; i++) {
      const s = sim.step({ p: {
        ...createEmptyRawKeys(), throttleMode: 'persistent',
        pitchDown: i >= 18 && i < 66, throttleUp: i >= 18 && i < 102,
      } });
      chorusStep(sim, s);
      if (marks.at(-1) !== sim.survey!.index) marks.push(sim.survey!.index);
    }
    expect(marks).toEqual([0, 1, 0]);
    expect(f.medium).toBe('submerged');
    expect(f.chorus?.recorder).toBeFalsy();
    expect(f.chart.discoveries).toEqual(mode === 'solo' ? ['twin_mirrors'] : []);
    expect(f.chart.qualifications).toEqual([]);
  });
