import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultDossier, hydrateChart } from '../src/ai/dossier';
import { positionCrew } from '../src/campaign/crewLaunch';
import { region } from '../src/campaign/expedition';
import { retryApproach } from '../src/campaign/flightLessons';
import { expeditionVector } from '../src/campaign/routeBoard';
import { RadioCaption } from '../src/hud/helmetChannel';
import { CockpitCrtDisplay, setGlobalCrtMode, setGlobalCrtTacticalContext } from '../src/cockpit/crtDisplay';
import { recordLoad } from '../src/cockpit/loadHistory';
import { pressCrewSwitch, wingLamp } from '../src/cockpit/formationScope';
import { instruments, recoveryAction, timedAction } from '../src/cockpit/flightInstruments';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { ChorusFlight, chorusInputs, chorusStep } from '../src/sim/chorus';
import { FlightJudge } from '../src/sim/flightJudge';

function waterFlight(tier: 'stardust' | 'velvet_saucer', inbound = false) {
  const sim = new FluidSimEngine(1979);
  const judge = new FlightJudge();
  const enc = region('twin_mirrors');
  const dossier = createDefaultDossier();
  dossier.chart.qualifications.push('ridge');
  sim.initWorld({ ...enc, encounterId: enc.id, expedition: true,
    arrivalTick: inbound ? 3654 : undefined, hudDisabledPureFlow: inbound, spawns: [{
    id: 'player', name: 'Pilot', isPlayer: true, tier, autoTrim: true,
    pos: inbound ? { ...enc.playerSpawnPos, y: 1610 } : enc.playerSpawnPos,
    vel: enc.playerSpawnVel, upgrades: dossier.upgrades,
  }] });
  const p = sim.getPlayer()!;
  hydrateChart(p, enc.id, dossier);
  return { sim, judge, p };
}

describe('the physical display between ordinary repaints', () => {
  let display: CockpitCrtDisplay;
  let glass: string[];
  let rows: { text: string, x: number, y: number, width: number, font: string }[];
  beforeEach(() => {
    // Keep the last displayed text until the next full backdrop repaint.
    glass = [];
    rows = [];
    const gradient = () => ({ addColorStop() {} });
    let backdrop: unknown;
    const ctx = new Proxy({
      createLinearGradient: gradient, createRadialGradient: gradient,
      drawImage(image: unknown) {
        backdrop ??= image;
        if (image === backdrop) glass.length = 0;
      },
      font: '',
      fillText(text: string, x: number, y: number, width: number) {
        glass.push(text);
        rows.push({ text, x, y, width, font: this.font });
      },
    }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    display = new CockpitCrtDisplay();
  });
  afterEach(() => {
    setGlobalCrtMode('aero');
    setGlobalCrtTacticalContext(null);
    display.texture.dispose();
    vi.unstubAllGlobals();
  });

  it('keeps a measured Wave recovery on the flight glass until the next safety call', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'calibration';
    const c = f.chorus = new ChorusFlight('practice', f.world);
    c.energyCue = f.cue = 'CATCH PUSH 0.04s';
    c.glide.target = 'O + [5] CATCH PUSH';
    const panel = instruments(signals, p);
    expect(timedAction(panel)).toBe(c.glide.target);
    setGlobalCrtMode('nav');
    display.update(p, signals.beatPhase, 0.04, signals, true);
    expect(glass).toContain(c.glide.target);
    f.pilotG = -4;
    expect(timedAction(instruments(signals, p))).toBe('');
    c.joined = true;
    expect(timedAction(panel)).toBe('');
  });

  it('separates wind work and manual yoke targets and clears them on overload', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const c = p.flight!.chorus = new ChorusFlight('practice', 'calibration');
    c.glide.exercise = 'crosswind';
    c.glide.target = '[4] CLIMB +3/11M';
    c.glide.receipt = 'H+211 V-5 D-102 J/kg';
    c.energyCue = 'PULL 0.09s';
    setGlobalCrtMode('nav');
    setGlobalCrtMode('aero');
    const frame = () => display.update(p, signals.beatPhase, 0.04, signals, true);
    frame();
    expect(glass).toEqual(expect.arrayContaining([c.glide.target, c.glide.receipt, '[4] PULL 0.09s']));
    expect(glass).not.toContain(c.energyCue);
    c.glide.fine = 'O + PULL 0.23s';
    frame();
    expect(glass).not.toContain(c.glide.fine);
    expect(glass).toContain(c.glide.receipt);
    c.glide.preferFine = true;
    frame();
    expect(glass).toEqual(expect.arrayContaining([c.glide.fine, 'CLIMB +3/11M', c.glide.receipt]));
    expect(glass.join()).not.toContain('[4]');
    expect(glass.join()).not.toContain('0.09s');
    c.glide.fine = '';
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, report: ['BEARING TO THE PASS'],
    });
    for (const mode of ['nav', 'orbit', 'aero'] as const) {
      setGlobalCrtMode(mode);
      glass.length = 0;
      c.glide.target = '[8] BANK 85/249°';
      c.energyCue = 'ROLL + PULL 0.54s';
      frame();
      expect(glass).toContain('[8] ROLL + PULL 0.54s');
      expect(glass).not.toContain('BEARING TO THE PASS');
      // Radar uses a different backdrop. Only count writes from the new frame.
      glass.length = 0;
      c.glide.target = 'BANK 220/249°';
      c.energyCue = 'ROLL RIGHT 0.17s';
      frame();
      expect(glass).toContain(c.energyCue);
      expect(glass).not.toContain('[8] ROLL + PULL 0.54s');
    }
    glass.length = 0;
    p.flight!.pilotG = 12;
    frame();
    expect(glass).not.toContain(c.glide.target);
    expect(glass).not.toContain(c.glide.receipt);
    expect(glass.join()).toContain('+G');
  });

  it('uses the moving water frame at the coupling boundary and restores air instruments on exit', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.chorus = new ChorusFlight('practice', 'twin_mirrors');
    f.medium = 'submerged';
    f.depthM = 14;
    p.vel = { x: 0, y: 0, z: -70 };
    p.flowSample.velocity = { x: 0, y: 0, z: -5.01 };
    setGlobalCrtMode('nav');
    setGlobalCrtMode('aero');
    const frame = () => display.update(p, signals.beatPhase, 0.04, signals);
    frame();
    expect(instruments(signals, p).tooFast).toBe(false);
    expect(glass).toContain('WATER 64.9 M/S · TOW <65');
    p.flowSample.velocity.z = -5;
    frame();
    expect(instruments(signals, p).tooFast).toBe(true);
    expect(glass).toContain('WATER 65.0 M/S · TOW <65');
    f.chorus.coupled = true;
    frame();
    expect(glass).toContain('WATER 65.0 M/S');
    expect(instruments(signals, p).tooFast).toBe(false);
    f.medium = 'air';
    frame();
    expect(instruments(signals, p).throughWater).toBeNull();
    expect(glass.join()).not.toContain('WATER ');
  });

  it.each(['polar', 'aero', 'orbit', 'nav'] as const)('answers a live bearing over %s and yields immediately to overload', mode => {
    const { sim, p } = waterFlight('velvet_saucer');
    const signals = sim.step({});
    const c = p.flight!.chorus = Object.assign(new ChorusFlight('practice', 'grand_harmonic'), {
      range: 27, ahead: -27, relativeSpeed: 3.7, orbitReport: '',
    });
    const tactical = {
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 032°',
    };
    setGlobalCrtMode('orbit');
    setGlobalCrtMode(mode === 'polar' ? 'aero' : mode);
    if (mode === 'polar') setGlobalCrtMode('aero');
    const selected = display.getMode();
    setGlobalCrtTacticalContext(tactical);
    const frame = () => display.update(p, signals.beatPhase, FIXED_DT, signals, true);
    frame();
    expect(glass).toEqual(expect.arrayContaining([tactical.bearing, 'AFT 27m', 'ΔV 3.7']));
    tactical.bearing = 'VHF · VELVET 245°';
    c.orbitReport = 'PASS 17M IN 2.4S · BEND 1.5M/S';
    frame();
    expect(glass).toEqual(expect.arrayContaining(['VHF 245°', 'PASS 17M IN 2.4S', 'BEND 1.5M/S']));
    glass.length = 0;
    c.orbitReport = 'PASS 22M IN 10.3S · LYRA 65M IN 9.7S · BEND 17.9M/S R';
    frame();
    expect(glass).toEqual(expect.arrayContaining(['VHF 245°', 'PASS 22M 10.3S', 'LYRA 65M 9.7S', 'BEND 17.9M/S R']));
    c.orbitReport = 'RIM HIT IN 0.5S · BEND 0.1M/S R';
    frame();
    expect(glass).toContain('RIM HIT IN 0.5S');
    c.orbitReport = 'RIM HIT NOW · LYRA 23M IN 0.8S · BEND 1.7M/S R';
    frame();
    expect(glass).toEqual(expect.arrayContaining(['RIM HIT NOW', 'LYRA 23M 0.8S']));
    c.orbitReport = 'RANGE 67M IN 8.3S · LYRA WING HIT IN 8.3S · BEND 1.2M/S L';
    frame();
    expect(glass).toEqual(expect.arrayContaining(['RANGE 67M 8.3S', 'LYRA WING HIT 8.3S', 'BEND 1.2M/S L']));
    c.orbitReport = 'PASS 22M IN 10.3S · LYRA IMPACT IN 8.2S · BEND 17.9M/S R';
    frame();
    expect(glass).toContain('LYRA IMPACT 8.2S');
    glass.length = 0;
    c.orbitPlot = 'DRIVE 12S';
    c.orbitReport = 'RANGE 54M IN 12.0S · LYRA 65M IN 9.7S · BEND 17.9M/S R';
    frame();
    expect(glass).toEqual(expect.arrayContaining(['245° DRIVE 12S', 'RANGE 54M 12.0S', 'LYRA 65M 9.7S']));
    glass.length = 0;
    c.orbitPlot = 'SPACE 12S';
    frame();
    expect(glass).toContain('245° SPACE 12S');
    c.orbitPlot = 'SPACE 11.2S';
    c.orbitReport = 'RIM HIT IN 11.2S · BEND 0.0M/S';
    frame();
    const direction = rows.find(row => row.text === '245° SPACE 11.2S')!;
    const bend = rows.find(row => row.text === 'BEND 0.0M/S')!;
    expect(direction.y).toBe(bend.y);
    expect(bend.x - direction.x - direction.width).toBeGreaterThanOrEqual(24);
    expect(bend.x + bend.width).toBeLessThanOrEqual(496);
    // Radar and polar use distinct backdrops. Inspect actual next-frame writes.
    glass.length = 0;
    p.flight!.pilotG = 9;
    signals.simTime += FIXED_DT;
    recordLoad(p, signals.simTime);
    frame();
    expect(glass.join()).not.toContain('245°');
    expect(glass.join()).toContain('+G');
    expect(glass).toEqual(expect.arrayContaining(['SEAT 9.0g', 'PK +9.0g']));
    if (mode !== 'aero') {
      expect(glass).toContain(mode.toUpperCase());
      expect(rows.find(r => r.text === 'PK +9.0g')?.y).toBe(23);
      glass.length = 0;
      p.flight!.pilotG = 8.5;
      signals.simTime += FIXED_DT;
      recordLoad(p, signals.simTime);
      frame();
      expect(glass).toEqual(expect.arrayContaining(['SEAT 8.5g', 'PK +9.0g']));
      expect(glass.at(-1)).toContain('+G');
    }
    if (mode === 'aero') {
      expect(glass).toEqual(expect.arrayContaining(['AFT 27m', 'AT 0.0', 'ΔV 3.7']));
      c.ahead = 18;
      c.right = -23;
      c.above = 12;
      c.closing = -2.8;
      c.range = 32;
      c.relativeSpeed = 4.2;
      rows.length = 0;
      frame();
      expect(glass).toEqual(expect.arrayContaining(['FWD 32m', 'OUT 2.8', 'ΔV 4.2']));
      const offsets = rows.find(r => r.text === 'L23m ↑12m');
      expect(offsets).toMatchObject({ x: 248, y: 132, width: 250 });
      expect(rows.find(r => r.text === 'PK +9.0g')!.x).toBeLessThan(24);
      const motions = rows.filter(r => r.text.startsWith('FWD ') || r.text.startsWith('ΔV '));
      expect(motions).toHaveLength(2);
      for (const r of motions) {
        const load = rows.find(b => /^(HULL|SEAT) /.test(b.text) && Math.abs(b.y - r.y) <= 1)!;
        expect(load.width).toBeGreaterThan(200);
        expect(r.x - load.x - load.width).toBeGreaterThanOrEqual(20);
      }
      expect(glass.at(-1)).toContain('+G');
      expect(glass.join()).not.toContain('245°');
    }
    expect(display.getMode()).toBe(selected);
    glass.length = 0;
    tactical.bearing = '';
    p.flight!.pilotG = 1;
    frame();
    expect(display.getMode()).toBe(selected);
    expect(glass).toContain(mode === 'polar' ? '1 POLAR' : '1 AERO');
    if (mode !== 'aero') expect(glass).not.toContain('SEAT 1.0g');
  });

  it.each(['polar', 'aero', 'orbit', 'nav'] as const)('rejects a solo dip on %s while waiting for the other pilot', mode => {
    const { sim, p } = waterFlight('velvet_saucer');
    const signals = sim.step({});
    const f = p.flight!;
    f.destination = 'grand_harmonic';
    f.transit = 0.99;
    f.world = 'roche_slingshot';
    f.cue = 'LOWER NOSE TO CROSS';
    const c = f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      joined: true, pairReady: false, orbitCue: 'EASE OFF · REGROUP',
      range: 126, ahead: -126, relativeSpeed: 32,
    });
    setGlobalCrtMode('orbit');
    setGlobalCrtMode(mode === 'polar' ? 'aero' : mode);
    if (mode === 'polar') setGlobalCrtMode('aero');
    const frame = () => display.update(p, signals.beatPhase, FIXED_DT, signals);
    frame();
    expect(glass).toContain(c.orbitCue);
    expect(glass).not.toContain(f.cue);
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 020°',
    });
    c.pilotCue = 'MOON · CLIMB';
    glass.length = 0;
    frame();
    expect(glass).toContain(c.pilotCue);
    expect(glass.join()).not.toContain('020°');

    c.pilotCue = '';
    c.orbitCue = 'CONTACT · SPACE + Q';
    c.range = 35.44;
    c.ahead = -35.44;
    c.relativeSpeed = 0;
    glass.length = 0;
    frame();
    expect(glass).toContain(c.orbitCue);
    expect(glass.join()).not.toMatch(/020°|REGROUP|LOWER NOSE/);
    c.joined = false;
    c.range = 3.1;
    c.ahead = -3.1;
    c.relativeSpeed = 0;
    for (const instruction of ['BREAK · SPACE + SHIFT', 'LYRA · SPACE + E']) {
      c.orbitCue = instruction;
      glass.length = 0;
      frame();
      expect(glass.filter(s => s === instruction)).toHaveLength(1);
      expect(glass.join()).not.toContain('020°');
    }
  });

  it.each(['polar', 'aero', 'orbit', 'nav'] as const)('shows the collision vector and escape together over %s', mode => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'roche_slingshot';
    const c = f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      range: 22, ahead: 21, relativeSpeed: 21, orbitReport: 'RIM HIT IN 0.6S · BEND 0.2M/S',
    });
    setGlobalCrtMode('orbit');
    setGlobalCrtMode(mode === 'polar' ? 'aero' : mode);
    if (mode === 'polar') setGlobalCrtMode('aero');
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 001°',
    });
    const frame = () => {
      glass.length = 0;
      signals.simTime += FIXED_DT;
      display.update(p, signals.beatPhase, FIXED_DT, signals, true);
    };
    frame();
    for (const cue of ['EVADE · SPACE + Q', 'VEER · SPACE + E', 'CONTACT · SPACE + Q',
      'BREAK · SPACE + X', 'LYRA · SPACE + Q']) {
      c.orbitCue = cue;
      frame();
      expect(glass).toEqual(expect.arrayContaining(['RIM HIT IN 0.6S', 'VHF 001°', 'ΔV 21.0']));
      expect(glass.at(-1)).toBe(cue);
      expect(glass.filter(s => s === cue)).toHaveLength(1);
    }
    f.pilotG = -4.5;
    frame();
    expect(glass.at(-1)).toContain('−G');
    expect(glass.join()).not.toMatch(/001°|RIM HIT/);
  });

  it.each(['aero', 'orbit', 'nav'] as const)('holds time-critical maneuver calls on %s through R and releases them on recovery', mode => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'velvet_shear';
    const c = f.chorus = Object.assign(new ChorusFlight('rescue', f.world), {
      range: 35, ahead: 30, relativeSpeed: 7, joined: true, objective: 'FOLLOW MIST',
    });
    setGlobalCrtMode('nav');
    setGlobalCrtMode(mode);
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 097°',
    });
    const frame = () => {
      glass.length = 0;
      signals.simTime += FIXED_DT;
      display.update(p, signals.beatPhase, FIXED_DT, signals, true);
    };
    for (const cue of ['RELEASE E · HOLD LINE', 'RELEASE Q · HOLD LINE',
      'BANK · A TO LEVEL', 'BANK · D TO LEVEL', 'VELVET · TAP SHIFT',
      'SHIFT · MORE POWER', 'SHIFT · TAP TO CLOSE', 'RELEASE SHIFT · WAIT', 'RELEASE · LEVEL WINGS']) {
      if (cue === 'RELEASE · LEVEL WINGS') f.world = 'grand_harmonic';
      c.pilotCue = cue;
      frame();
      expect(timedAction(instruments(signals, p))).toBe(cue);
      expect(glass.at(-1)).toBe(cue);
      expect(glass.join()).not.toMatch(/097°|FOLLOW MIST/);
    }
    f.pilotG = 11;
    frame();
    expect(glass.at(-1)).toContain('+G');
    expect(timedAction(instruments(signals, p))).toBe('');
    f.pilotG = 1;
    c.sharedLift = true;
    frame();
    expect(glass.join()).toContain('097°');
  });

  it('answers a fresh physical rocker through a brief release, but drops it on hazard', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'grand_harmonic';
    const c = f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      range: 35, ahead: -31, relativeSpeed: 2, right: 16, joined: true, pilotCue: 'RELEASE · LEVEL WINGS',
    });
    setGlobalCrtMode('nav');
    const tactical = {
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 153°',
    };
    setGlobalCrtTacticalContext(tactical);
    const frame = () => {
      glass.length = 0;
      signals.simTime += FIXED_DT;
      display.update(p, signals.beatPhase, FIXED_DT, signals);
    };
    frame();
    expect(glass.join()).not.toContain('153°');
    pressCrewSwitch(f, signals.simTime, 'R');
    frame();
    expect(glass).toEqual(expect.arrayContaining(['VHF · VELVET 153°', 'AFT 35m', 'ΔV 2.0']));
    expect(glass.at(-1)).toBe(c.pilotCue);
    tactical.bearing = 'VHF · VELVET 158°';
    frame();
    expect(glass).toContain(tactical.bearing);
    c.pilotCue = 'VELVET · HOLD LEVEL';
    frame();
    expect(glass).toContain(tactical.bearing);
    c.pilotCue = 'RELEASE · LEVEL WINGS';
    pressCrewSwitch(f, signals.simTime, 'U');
    frame();
    expect(glass).toContain('TAIL LIVE');
    expect(glass.at(-1)).toBe(c.pilotCue);
    expect(glass).not.toContain(tactical.bearing);
    pressCrewSwitch(f, signals.simTime, 'R');
    f.pilotG = -3;
    frame();
    expect(glass.join()).not.toMatch(/158°|TAIL LIVE/);
    expect(glass.at(-1)).toContain('−G');
  });

  it('gives the long bearing and projection time a readable share of the VHF plot', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'roche_slingshot';
    f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      ahead: 56, range: 56, relativeSpeed: 5, orbitPlot: 'SPACE 11.9S',
      orbitReport: 'RIM HIT IN 11.9S · BEND 0.1M/S',
    });
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 077°',
    });
    display.update(p, signals.beatPhase, 0.04, signals, true);
    const direction = rows.find(r => r.text === '077° SPACE 11.9S')!;
    const bend = rows.find(r => r.text === 'BEND 0.1M/S')!;
    expect(direction.font).toBe('bold 36px monospace');
    expect(direction.width).toBeGreaterThanOrEqual(248);
    expect(bend.width).toBeGreaterThanOrEqual(200);
    expect(bend.x - direction.x - direction.width).toBeGreaterThanOrEqual(24);
    expect(bend.x + bend.width).toBeLessThanOrEqual(496);
    expect(glass).toContain('RIM HIT IN 11.9S');
  });

  it('keeps actual lunar pull, clearance and headings clear of the formation and action strips', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'roche_slingshot';
    const moon = { ...sim.gravity.bodies[0], name: 'Lyra', radius: 36, softeningRadius: 44,
      periapsisShellRadius: 90, mu: 120000, pos: { ...p.pos, x: p.pos.x + 252 } };
    f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      ahead: 40, range: 42, relativeSpeed: 2.8, orbitCue: 'HOLD · 3.0 / 5 S',
    });
    setGlobalCrtMode('orbit');
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [moon],
      windVec: { x: 0, y: 0, z: 0 },
    });
    display.update(p, signals.beatPhase, 0.04, signals);
    const planner = rows.filter(r => r.x === 18 || r.x === 161);
    expect(planner.map(r => r.text)).toEqual([
      'LYRA', '1.2km', 'CLR 216m', 'PULL 0.00g', expect.stringMatching(/^TAN /), expect.stringMatching(/^ALN /),
      expect.stringMatching(/^HDG /), expect.stringMatching(/^NET /),
    ]);
    expect(planner.every(r => r.font === 'bold 28px monospace' && r.y <= 264 && r.x + r.width <= 291)).toBe(true);
    expect(glass).toContain('FWD 42m');
    expect(glass.at(-1)).toBe('HOLD · 3.0 / 5 S');
  });

  it('withdraws a broken Stardust orbital hold on the first burn tick during a live VHF plot', () => {
    const sim = new FluidSimEngine(1979);
    const world = 'roche_slingshot';
    const enc = region(world);
    const c = new ChorusFlight('practice', world);
    const spawns: CraftSpawnConfig[] = [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'stardust', upgrades: createDefaultDossier().upgrades,
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel,
    }];
    positionCrew(enc, c, spawns);
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns });
    const p = sim.getPlayer()!;
    p.flight!.chorus = c;
    const burn = (forward: boolean) => {
      const i = sim.tickCount;
      const keys = { player: { ...createEmptyRawKeys(), throttleMode: 'persistent' as const, signature: true,
        throttleDown: i >= 920 && i < 958, throttleUp: forward } };
      chorusInputs(sim, keys);
      const s = sim.step(keys);
      chorusStep(sim, s);
      return s;
    };
    while (sim.tickCount < 1008) burn(false);
    pressCrewSwitch(p.flight!, sim.simTime, 'R');
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, bearing: 'VHF · VELVET 000°',
    });
    const frame = (forward: boolean) => {
      const s = burn(forward);
      display.update(p, s.beatPhase, FIXED_DT, s, true);
    };
    frame(false);
    frame(false);
    expect(glass.at(-1)).toBe('HOLD · 0.4 / 5 S');
    expect(glass).toContain('ΔV 2.9');
    const report = c.orbitReport;
    for (let i = 0; i < 3; i++) {
      frame(true);
      expect(c.orbitReport).toBe(report);
      expect(c.matchedSeconds).toBe(0);
      expect(c.relativeSpeed).toBeGreaterThan(3);
      expect(glass.at(-1)).toBe(c.orbitCue);
      expect(glass).toContain('ΔV ' + c.relativeSpeed.toFixed(1));
      expect(glass).toContain('VHF 243');
    }
  });

  it('repaints guidance independently from a stable report without oversampling a steady track', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'velvet_shear';
    const c = f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      range: 35, ahead: -31, relativeSpeed: 2, joined: true, pilotCue: 'VELVET · HOLD LEVEL',
    });
    const tactical = {
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, story: 'CHORUS IS HOME',
    };
    setGlobalCrtTacticalContext(tactical);
    const frame = () => {
      signals.simTime += FIXED_DT;
      display.update(p, signals.beatPhase, FIXED_DT, signals);
    };
    frame();
    c.pilotCue = 'VELVET · EASE RIGHT';
    frame();
    expect(glass).toEqual(expect.arrayContaining([c.pilotCue, tactical.story]));
    tactical.story = 'EYES ON THE VALLEY';
    frame();
    expect(glass).toContain(tactical.story);
    const start = display.texture.version;
    for (let i = 0; i < 120; i++) frame();
    expect(display.texture.version - start).toBe(30);
  });

  it('pairs one Orion clock with the live station limits and keeps time under a load warning', () => {
    const { sim, p } = waterFlight('stardust');
    const signals = sim.step({});
    const f = p.flight!;
    f.world = 'roche_slingshot';
    const c = f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      ahead: 40, range: 42, relativeSpeed: 2.8, matchedSeconds: 599 / 120, orbitCue: 'HOLD · 4.9 / 5 S',
    });
    const frame = (mode: 'aero' | 'nav') => {
      setGlobalCrtMode(mode);
      glass.length = 0;
      display.update(p, signals.beatPhase, FIXED_DT, signals);
      expect(glass.filter(line => line.includes('4.9'))).toEqual([c.orbitCue]);
    };
    frame('nav');
    expect(glass).toContain('≤3 m/s');
    frame('aero');
    expect(glass).toContain('16–75m · ΔV ≤3 m/s');
    f.pilotG = -4;
    glass.length = 0;
    display.update(p, signals.beatPhase, FIXED_DT, signals);
    expect(glass).toContain('MATCH 4.9 / 5s');
    expect(glass).not.toContain(c.orbitCue);
    expect(glass.at(-1)).toContain('−G');
  });

  it('refreshes a closure reversal and distinguishes measured power from a qualified wake hold', () => {
    const { sim, p } = waterFlight('velvet_saucer');
    const s = sim.step({});
    const f = p.flight!;
    f.world = 'grand_harmonic';
    const crew = new ChorusFlight('practice', f.world);
    const c = Object.assign(crew, {
      range: 39, ahead: -39, right: 12, relativeSpeed: 17.9, joined: true, wakePower: 3,
      wingmate: { world: f.world, ticks: 0 },
    });
    f.chorus = c;
    setGlobalCrtMode('nav');
    setGlobalCrtMode('aero');
    const frame = (closing: number) => {
      c.closing = closing;
      s.simTime += FIXED_DT;
      display.update(p, s.beatPhase, FIXED_DT, s);
    };
    frame(0.051);
    expect(glass).toContain('IN 0.1');
    expect(glass).toContain('WAKE +3 W/kg · ALIGN');
    expect(wingLamp(c, 1)).toBe(0x34edff);
    frame(0.0475);
    expect(glass).toContain('AT 0.0');
    frame(-0.05);
    expect(glass).toContain('OUT 0.1');
    c.relativeSpeed = 1.6;
    c.wingmate.ticks = 143;
    frame(-0.06);
    expect(glass).toContain('WAKE +3 W/kg · 1.1s');
    expect(wingLamp(c, 1)).toBe(0x34edff);
    c.wingmate.ticks++;
    c.sharedLift = true;
    frame(-0.06);
    expect(glass).toContain('WAKE +3 W/kg · SHARED');
    expect(wingLamp(c, 1)).toBe(0x45ff80);
    c.wakePower = 1.7;
    frame(-0.06);
    expect(glass).toContain('WAKE +1.7 W/kg · SHARED');
    expect(wingLamp(c, 1)).toBe(0x45ff80);
    c.wakePower = 3;
    // The visit remains recorded even if the aircraft leave station.
    c.wingmate.ticks = 0;
    c.relativeSpeed = 16;
    frame(-0.06);
    expect(wingLamp(c, 1)).toBe(0x34edff);
    expect(glass).toContain('ΔV 16.0');
    expect(glass).toContain('LIFT ✓');
    c.pilotCue = 'VELVET · I FEEL IT';
    c.wakePower = -1.5;
    frame(-0.06);
    expect(wingLamp(c, 1)).toBe(0xff6300);
    expect(glass).toEqual(expect.arrayContaining(['LIFT ✓', 'WAKE -1.5 W/kg', 'VELVET · OFFSET NOW']));
    expect(glass.join()).not.toContain('SHARED');
    expect(glass.join()).not.toContain('I FEEL IT');
    c.wakePower = 0;
    frame(-0.06);
    expect(glass).toContain('VELVET · THANK YOU');
    expect(c.sharedLift).toBe(true);
    c.relativeSpeed = 1;
    c.wingmate.ticks = 1;
    c.wakePower = 1.5;
    frame(-0.06);
    expect(glass).toContain('WAKE +1.5 W/kg · SHARED');
    expect(glass).not.toContain('LIFT ✓');
    expect(glass).toContain('VELVET · I FEEL IT');
  });

  it('refreshes a fast pull immediately even with the same recovery cue and coasts at 30 Hz', () => {
    const { sim, p } = waterFlight('stardust');
    setGlobalCrtMode('nav');
    setGlobalCrtMode('aero');
    const f = p.flight!;
    const s = sim.step({});
    const paint = (g: number, perfusion: number) => {
      f.pilotG = f.hullG = g;
      p.aero.cerebralPerfusion = perfusion;
      s.simTime += FIXED_DT;
      display.update(p, s.beatPhase, FIXED_DT, s);
    };
    paint(13.4, 0.9);
    expect(glass).toEqual(expect.arrayContaining(['SEAT 13.4g', 'PERF 90%']));
    paint(15.2, 0.81);
    expect(glass).toEqual(expect.arrayContaining(['HULL 15.2g', 'SEAT 15.2g', 'PERF 81%']));
    expect(glass).not.toContain('PERF 90%');
    paint(15.2, 0.8);
    expect(glass).toContain('PERF 80%');
    paint(1, 1);
    const start = display.texture.version;
    for (let tick = 0; tick < 120; tick++) paint(1 + Math.sin(tick) * 0.01, 1);
    expect(display.texture.version - start).toBe(30);
    paint(1.6, 1);
    expect(glass).toContain('SEAT 1.6g');
    paint(1.6, 0.67);
    expect(glass).toContain('PERF 67%');
  });

  it('puts U on the spare tab without moving or shrinking the signed peak, even between sweeps', () => {
    const { sim, p } = waterFlight('velvet_saucer');
    const s = sim.step({});
    const f = p.flight!;
    f.world = 'velvet_shear';
    f.chorus = Object.assign(new ChorusFlight('practice', f.world), {
      range: 39, ahead: -39, right: 18, above: 3, relativeSpeed: 5, closing: -3.4,
    });
    setGlobalCrtMode('nav');
    setGlobalCrtMode('aero');
    const frame = (g: number) => {
      s.simTime += FIXED_DT;
      f.pilotG = f.hullG = g;
      rows.length = 0;
      display.update(p, s.beatPhase, FIXED_DT, s);
    };
    frame(-3.3);
    frame(1);
    const peak = rows.find(r => r.text === 'PK -3.3g');
    expect(peak).toMatchObject({ x: 255, y: 98, width: 237, font: 'bold 37px monospace' });
    pressCrewSwitch(f, s.simTime, 'U');
    frame(1);
    expect(rows.filter(r => r.text === 'TAIL LIVE')).toEqual([
      { text: 'TAIL LIVE', x: 434, y: 24, width: 123, font: 'bold 27px monospace' },
    ]);
    expect(rows).toContainEqual(peak);
    for (const item of ['SEAT 1.0g', 'HULL 1.0g']) {
      expect(rows.find(r => r.text === item)?.width).toBeGreaterThan(210);
    }
    expect(glass).toEqual(expect.arrayContaining(['SEAT 1.0g', 'HULL 1.0g', 'R18m ↑3m', 'OUT 3.4', 'ΔV 5.0']));
    s.simTime += 0.9 - FIXED_DT;
    frame(1);
    expect(glass).not.toContain('TAIL LIVE');
    expect(glass).toContain('TAB/CLK');
  });

  it('retains all three mode keys beside BITE and the VHF lamp at cockpit scale', () => {
    const { sim, p } = waterFlight('stardust');
    for (const mode of ['orbit', 'nav', 'aero'] as const) {
      setGlobalCrtMode(mode);
      const tactical = {
        landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
        windVec: { x: 0, y: 0, z: 0 }, biteTestRemaining: mode === 'orbit' ? 1 : 0,
      };
      setGlobalCrtTacticalContext(tactical);
      rows.length = 0;
      const signals = sim.step({});
      display.update(p, signals.beatPhase, 0.04, signals, true);
      const tabs = rows.filter(r => r.y === (mode === 'aero' ? 24 : 19));
      expect(tabs.slice(0, 4).map(t => t.text)).toEqual([
        '1 AERO', '2 NAV', '3 ORBIT', mode === 'orbit' ? 'BITE 10CH' : 'VHF 243',
      ]);
      expect(tabs.slice(0, 4).every(t => t.font === (mode === 'aero' ? 'bold 27px monospace' : 'bold 23px monospace'))).toBe(true);
    }
  });

  it('keeps lift, arch and waypoint vectors legible above a competing load warning', () => {
    const { sim, p } = waterFlight('velvet_saucer');
    const signals = sim.step({});
    const { x, y, z } = p.pos;
    p.flight!.pilotG = 9;
    setGlobalCrtMode('nav');
    setGlobalCrtTacticalContext({
      landmarks: [{ id: 'a', kind: 'sea_arch', pos: { x: x + 700, y, z }, yaw: 0, height: 60, span: 130 }],
      thermals: [{ id: 't', x, z: z + 1500, baseY: 0, topY: 700, peakUpdraft: 15, radius: 90 }],
      rings: [{ id: 'w', label: 'WEST', pos: { x: x - 500, y, z }, normal: { x: 1, y: 0, z: 0 },
        radius: 50, passed: false }],
      rivals: [], orbitingBodies: [], windVec: { x: 0, y: 0, z: 0 },
    });
    display.update(p, signals.beatPhase, FIXED_DT, signals);
    const labels = ['+15m/s 180° 1500m', 'ARCH 090° 700m', 'WPT 270° 500m'];
    const shown = rows.filter(r => labels.includes(r.text));
    expect(shown.map(r => r.text)).toEqual(labels);
    expect(shown.map(r => r.y)).toEqual([212, 238, 264]);
    expect(shown.every(r => r.font === 'bold 27px monospace')).toBe(true);
    expect(glass.join()).toContain('+G');
  });

  it('withdraws a cleared bearing even if retry leaves the exact same lesson cue', () => {
    const sim = new FluidSimEngine(1979);
    const judge = new FlightJudge();
    const enc = region('calibration');
    sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, hudDisabledPureFlow: true, spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
      pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, upgrades: createDefaultDossier().upgrades,
    }] });
    const p = sim.getPlayer()!;
    const radio = new RadioCaption();
    const frame = () => {
      const s = sim.step({});
      judge.step(p, s);
      setGlobalCrtTacticalContext({
        landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
        windVec: { x: 0, y: 0, z: 0 }, report: radio.cockpitReport(p.flight),
      });
      display.update(p, s.beatPhase, FIXED_DT, s);
    };
    for (let i = 0; i < 360; i++) frame();
    const cue = p.flight!.cue;
    const bearing = expeditionVector(sim);
    radio.tune(bearing, 6, true, true, p.flight);
    frame();
    expect(glass).toContain('VHF 243 · R TO REPEAT');
    expect(retryApproach(sim, judge)).toBe(true);
    radio.clear();
    frame();
    expect(p.flight!.cue).toBe(cue);
    expect(expeditionVector(sim)).not.toBe(bearing);
    expect(glass).not.toContain('VHF 243 · R TO REPEAT');
    expect(glass).toContain(cue);
  });

  it.each(['aero', 'nav', 'orbit'] as const)('answers a Pure Flow arrival request on %s until a timed dive', mode => {
    const { sim, judge, p } = waterFlight('velvet_saucer', true);
    const radio = new RadioCaption();
    const flight = p.flight!;
    const signals = sim.step({});
    expect(sim.passage.inbound).toBe(true);
    const vector = expeditionVector(sim);
    const rearmAlt = Math.round(sim.atmoProfile.karmanAltitudeM * (850 / 1200));
    expect(rearmAlt).toBe(747);
    expect(vector).toContain(`Pelagia · Descend below ${rearmAlt} m`);
    radio.tune(vector, 6, true, true, flight);
    setGlobalCrtMode(mode);
    const report = radio.cockpitReport(flight);
    expect(report?.join(' ')).toBe(vector);
    setGlobalCrtTacticalContext({
      landmarks: [], thermals: [], rings: [], rivals: [], orbitingBodies: [],
      windVec: { x: 0, y: 0, z: 0 }, report,
    });
    display.update(p, signals.beatPhase, FIXED_DT, signals);
    expect(glass).toEqual(expect.arrayContaining([...report!, 'VHF 243 · R TO REPEAT', 'RSV 100%']));
    expect(radio.advance(5.99, flight)).toBe(vector);
    expect(radio.cockpitReport(flight)).toBe(report);
    expect(radio.advance(0.02, flight)).toBe('');
    expect(radio.cockpitReport(flight)).toBeUndefined();

    // Even if the request was already forwarded before physics advanced,
    // the action overrides it on the first painted frame.
    expect(retryApproach(sim, judge)).toBe(true);
    const entry = sim.step({});
    judge.step(p, entry);
    expect(flight.cueAction).toBe('dive');
    glass.length = 0;
    display.update(p, entry.beatPhase, FIXED_DT, entry);
    expect(glass).toContain(flight.cue);
    expect(glass).not.toContain('VHF 243 · R TO REPEAT');
  });

  it.each(['nav', 'orbit'] as const)('keeps actual depth and bed beside the %s map', mode => {
    const { sim, judge, p } = waterFlight('stardust');
    expect(retryApproach(sim, judge)).toBe(true);
    setGlobalCrtMode(mode);
    for (let i = 0; i < 600; i++) {
      const signals = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent',
        pitchDown: i >= 17 && i < 65, throttleUp: i >= 17 && i < 99,
      } });
      judge.step(p, signals);
      const flight = p.flight!;
      if (flight.cue !== 'PULL UP AT VENT') continue;
      display.update(p, signals.beatPhase, FIXED_DT, signals);
      expect(glass).toEqual(expect.arrayContaining(['DEPTH', Math.round(flight.depthM) + 'm',
        'BED', Math.round(flight.bottomClearanceM!) + 'm', 'RSV 100%', flight.cue]));
      return;
    }
    throw new Error('Vent missed');
  });

  it.each(['nav', 'orbit'] as const)('carries a steep breach into a recoverable %s exit', mode => {
    const { sim, judge, p } = waterFlight('velvet_saucer');
    const raw = { ...createEmptyRawKeys(), throttleMode: 'persistent' } as const;
    for (let i = 0; i < 53; i++) judge.step(p, sim.step({ player: raw }));
    expect(retryApproach(sim, judge)).toBe(true);
    setGlobalCrtMode(mode);
    let pull = Infinity, lower = Infinity, heading = false;
    for (let i = 0; i < 1700; i++) {
      const signals = sim.step({ player: { ...raw, throttleUp: i >= 14 && i < 95,
        pitchDown: (i >= 14 && i < 61) || (i >= lower && i < lower + 42),
        pitchUp: i >= pull && i < pull + 108,
      } });
      judge.step(p, signals);
      const cue = p.flight!.cue;
      if (cue === 'PULL UP AT VENT') pull = Math.min(pull, i + 32);
      if (cue !== 'LOWER NOSE GENTLY' && cue !== 'HOLD HEADING' && !cue.includes('CRADLE EARNED')) continue;
      display.update(p, signals.beatPhase, FIXED_DT, signals);
      expect(glass).toContain(cue);
      if (cue.includes('CRADLE EARNED')) {
        expect(Number.isFinite(lower) && heading).toBe(true);
        return;
      }
      expect(timedAction(instruments(signals, p))).toBe(cue);
      if (cue === 'LOWER NOSE GENTLY') lower = Math.min(lower, i + 25);
      else heading = true;
    }
    throw new Error('No recovery after correcting the breach');
  });

  it.each([1, 2, 4, 6])('withdraws boost and overrides the old cue on the first frame (stride %i)', stride => {
    for (const overload of [false, true]) {
      const sim = new FluidSimEngine(1979);
      const judge = new FlightJudge();
      const enc = region('calibration');
      sim.initWorld({ ...enc, encounterId: enc.id, expedition: true, spawns: [{
        id: 'player', name: 'Pilot', isPlayer: true, tier: 'sol_drifter', autoTrim: true,
        pos: enc.playerSpawnPos, vel: enc.playerSpawnVel, upgrades: createDefaultDossier().upgrades,
      }] });
      const p = sim.getPlayer()!;
      let seen = false, withdrawn = false;
      for (let i = 0; i < (overload ? 640 : 210); i++) {
        const raw = overload ? {
          throttleUp: true, boost: true, pitchUp: (i >= 420 && i < 473) || (i >= 569 && i < 614),
          pitchDown: i >= 473 && i < 569,
        } : { pitchUp: i < 72, rollRight: i < 72, boost: i >= 165 && i < 189 };
        const s = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent', ...raw } });
        judge.step(p, s);
        if (i % stride) continue;
        display.update(p, s.beatPhase, FIXED_DT * stride, s);
        const data = instruments(s, p);
        const recovery = recoveryAction(data);
        if (recovery) {
          expect(glass).toContain(recovery);
          expect(timedAction(data)).toBe('');
          expect(data.releaseReady).toBe(false);
        }
        if (overload) {
          seen ||= data.overload;
          withdrawn ||= data.blackout;
        } else {
          const live = data.carve === 'released';
          expect(data.windowSec > 0).toBe(live);
          expect(data.releaseReady).toBe(live);
          expect(timedAction(data) === 'TAP N · BOOST').toBe(live);
          expect(glass.filter(text => text === 'TAP N · BOOST')).toHaveLength(live ? 1 : 0);
          seen ||= live;
          withdrawn ||= seen && !live;
        }
      }
      expect(seen && withdrawn).toBe(true);
    }
  });
});
