import { describe, expect, it, vi } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { retryApproach } from '../src/campaign/flightLessons';
import { instruments, mediumReport } from '../src/cockpit/flightInstruments';
import { RadioCaption } from '../src/hud/helmetChannel';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FluidSimEngine } from '../src/sim/engine';
import { FlightJudge } from '../src/sim/flightJudge';
import { flightOf, qualifyFlight, type FlightWorld } from '../src/sim/flightMastery';
import { SPACE_ALTITUDE } from '../src/sim/passage';
import type { CraftTierId, RawKeyState, SimSignals } from '../src/sim/types';

function launch(world: FlightWorld, tier: CraftTierId = 'sol_drifter') {
  const sim = new FluidSimEngine(1979);
  const enc = ENCOUNTERS.find(e => e.id === world)!;
  sim.initWorld({ ...enc, encounterId: world, spawns: [{
    tier, id: 'pilot', name: 'Pilot', isPlayer: true, autoTrim: true,
    upgrades: { governorStripped: false, counterRotatingRotor: false, harmonicCapacitor: false, vortexSculptor: false },
    pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  const step = (keys: Partial<RawKeyState>) =>
    sim.step({ pilot: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...keys } });
  const judge = new FlightJudge();
  const flight = flightOf(p);
  if (world === 'twin_mirrors') {
    qualifyFlight(flight.chart, 'ridge');
    expect(retryApproach(sim, judge)).toBe(true);
  }

  // Exercise the real event dispatcher without building a Web Audio graph in Node.
  const audio = new DiscoSynthAudio();
  const ctx = { state: 'running', currentTime: 10 };
  const pullUp = vi.fn(), pulse = vi.fn(), ignition = vi.fn();
  let wind = 0;
  Object.assign(audio, {
    ctx, initialized: true, triggerGpwsPullUpWhoop: pullUp, triggerCockpitPulse: pulse,
    triggerApexWhipSnap: ignition, windFilter: {}, windSheenFilterL: {}, windSheenFilterR: {},
    windGain: { gain: { setTargetAtTime(value: number) { wind = value; } } },
  });
  const listen = (signals: SimSignals) => {
    ctx.currentTime = 10 + signals.simTime;
    audio.update(signals, { craft: p });
    return wind;
  };
  return { p, flight, judge, step, listen, pullUp, pulse, ignition };
}

describe('Flight guidance across media', () => {
  it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
    'keeps the lesson audible and visible across a controlled %s entry and breach', tier => {
      const { p, flight, judge, step, listen, pullUp, pulse } = launch('twin_mirrors', tier);
      let pull = Infinity;
      const hazards = new Set<string>();
      for (let i = 0; i < 1100 && flight.chart.qualifications.length < 2; i++) {
        if (p.pos.z < 135) pull = Math.min(i, pull);
        const elapsed = i - pull;
        const signals = step({
          pitchDown: flight.medium === 'air' && pull === Infinity, throttleUp: i < 85,
          pitchUp: elapsed >= 0 && elapsed < 48,
          signature: tier !== 'stardust' && elapsed >= 0 && elapsed < 40,
          boost: tier === 'stardust' && elapsed >= 0 && elapsed < 55,
        });
        judge.step(p, signals);
        const panel = instruments(signals, p);
        if (panel.hazard) hazards.add(panel.hazard);
        listen(signals);
      }
      expect(flight.chart.qualifications).toEqual(['ridge', 'breach']);
      expect([...hazards]).toEqual([]);
      expect(pullUp).not.toHaveBeenCalled();
      expect(pulse).toHaveBeenCalledExactlyOnceWith(expect.any(Number), 360, 920);
    });

  it('restores pull-up on raw release, shoals, rock, steep closure and rising terrain', () => {
    const { p, step, listen, pullUp } = launch('twin_mirrors');
    for (let i = 0; i < 12; i++) listen(step({ pitchDown: true }));
    expect(pullUp).not.toHaveBeenCalled();
    const released = step({});
    expect(p.controls.pitch).toBeLessThan(-0.38);
    expect(instruments(released, p).hazard).toBe('TERRAIN');
    listen(released);
    expect(pullUp).toHaveBeenCalledTimes(1);
    const held = step({ pitchDown: true });
    expect(instruments(held, p).near).toBe(false);
    p.aero.waterDepth = 11;
    expect(instruments(held, p).near).toBe(true);
    p.aero.waterDepth = 30;
    p.aero.overWater = false;
    expect(instruments(held, p).near).toBe(true);
    p.aero.overWater = true;
    p.vel.y = -15;
    expect(instruments(held, p).near).toBe(true);
    p.vel.y = -8;
    p.aero.forwardTerrainProfile = [-4, -4, 3];
    expect(instruments(held, p).near).toBe(true);
  });

  it('sounds one release cue then one ignition snap for a timed carve', () => {
    const { step, listen, pulse, ignition } = launch('calibration');
    for (let i = 0; i < 150; i++) {
      listen(step({ pitchUp: i < 77, rollLeft: i < 70, boost: i >= 137 }));
    }
    expect(pulse).toHaveBeenCalledExactlyOnceWith(expect.any(Number), 1180, 790);
    expect(ignition).toHaveBeenCalledTimes(1);
    expect(pulse).toHaveBeenCalledBefore(ignition);
  });

  it('retains flight instructions at the crossing and quiets wind off-route above the atmosphere', () => {
    const { p, step, flight, listen } = launch('calibration');
    const signals = step({});
    flight.expedition = true;
    flight.destination = 'twin_mirrors';
    flight.transit = 0.5;
    expect(mediumReport(instruments(signals, p))).toContain('E/W TO ABORT');
    const radio = new RadioCaption();
    radio.tune('Hold course', 6, true, true);
    expect(radio.advance(0.016, flight)).toBe('Hold course');
    flight.transit = 0.99;
    expect(radio.advance(0.016, flight)).toBe('');
    expect(mediumReport(instruments(signals, p))).toContain('LOWER NOSE TO CROSS');
    flight.destination = null;
    flight.transit = 0;
    p.pos.y = SPACE_ALTITUDE;
    signals.playerStalled = true;
    signals.icingFactor = 1;
    expect(instruments(signals, p)).toMatchObject({ air: false, hazard: '', clearance: null });
    expect(listen(signals)).toBe(0.0001);
    p.pos.y = 700;
    expect(instruments(signals, p).hazard).toBe('STALL');
    expect(listen(signals)).toBeGreaterThan(0.01);
  });

  it('binds a newly tuned arrival to this frame then drops it when the lesson changes', () => {
    const { flight } = launch('calibration');
    const radio = new RadioCaption();
    radio.advance(0, flight);
    flight.world = 'twin_mirrors';
    flight.cue = 'DIVE INTO CURRENT';
    radio.tune('Descend below 850 m', 6, true, true);
    expect(radio.advance(0.016, flight)).toBe('Descend below 850 m');
    flight.cue = 'HOLD TO WATER';
    expect(radio.advance(0.016, flight)).toBe('');
    expect(radio.requested).toBe(false);
  });
});
