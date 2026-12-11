import { instructorTemplate, pitchText } from '../src/hud/pitchGuidance';
import { createFlight } from '../src/sim/flightMastery';
import { helmetChannel, RadioCaption } from '../src/hud/helmetChannel';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import {
  DirectiveDirector,
  type DirectiveFrameInput,
  type EncounterDirectiveSeed,
} from '../src/hud/directiveDirector';

function makeSeed(overrides?: Partial<EncounterDirectiveSeed>): EncounterDirectiveSeed {
  return {
    encounterId: 'roche_slingshot',
    title: 'ROCHE SLINGSHOT // BINARY MOONS OF ORION-79',
    planetName: 'ORION-79 // ROCHE',
    hasOrbitingMoons: true,
    rivalCount: 1,
    calibrationGateCount: 0,
    ...overrides,
  };
}

function makeInput(overrides?: Partial<DirectiveFrameInput>): DirectiveFrameInput {
  return {
    simTime: 10,
    encounterId: 'roche_slingshot',
    activeHazard: false,
    terrainHazard: false,
    overGHazard: false,
    calibrationGateIndex: -1,
    calibrationGateTotal: 0,
    calibrationGateKind: '',
    calibrationGateLabel: '',
    calibrationComplete: false,
    aliveRivals: 1,
    initialRivals: 1,
    throttleLever: 0.55,
    recentThrottleDetent: false,
    boostOverheated: false,
    whipWindowSec: 0,
    recentWhipCarve: false,
    gLoad: 1.0,
    greyoutLevel: 0,
    cerebralPerfusion: 1.0,
    glocActive: false,
    alocRecovery: 0,
    recentGlocWakeUp: false,
    isStalled: false,
    localG: 0.68,
    oberthWindow: 0,
    oberthMultiplier: 1.0,
    tidalSaddle: 0,
    slingshotChain: 0,
    recentSlingshot: false,
    dominantBodyName: '',
    groundEffect: 0,
    soarBoostPulse: 0,
    leewardRotor: 0,
    icingFactor: 0,
    antiIceEnabled: false,
    agl: 220,
    ...overrides,
  };
}

describe('Item D — Attention-Tiered HUD DirectiveDirector & Contextual Pilot Coaching', () => {
  it('1. Every campaign encounter in ENCOUNTERS has a tailored arrival brief matching its real planet name and transitions HERO -> DOCKED', () => {
    const dir = new DirectiveDirector();
    for (const enc of ENCOUNTERS) {
      const planetShort = enc.planetarySystem.planetName.split('//')[0].trim().toUpperCase();
      dir.resetForEncounter({
        encounterId: enc.id,
        title: enc.title,
        planetName: enc.planetarySystem.planetName,
        hasOrbitingMoons: enc.planetarySystem.orbitingBodies.length > 0,
        rivalCount: enc.rivals.length,
        calibrationGateCount: enc.calibrationRings?.length ?? 0,
      });
      const snap = dir.update(makeInput({ encounterId: enc.id, simTime: 0.1 }), 0.1);
      expect(snap.directive.visible).toBe(true);
      expect(snap.directive.stage).toBe('hero');
      expect(snap.directive.category).toBe('WORLD ENTRY');
      expect(snap.directive.headline.toUpperCase()).toContain(planetShort);
      expect(snap.insight.visible).toBe(false);
    }

    // Advance past 5.2s hero duration -> smoothly docks into compact objective strip
    dir.resetForEncounter(makeSeed());
    for (let i = 0; i < 60; i++) {
      dir.update(makeInput({ simTime: 0.2 + i * 0.1 }), 0.1);
    }
    const docked = dir.getSnapshot();
    expect(docked.directive.stage).toBe('docked');
    expect(docked.directive.visible).toBe(true);
    expect(docked.directive.dockLabel).toContain('CASTOR-79');
  });

  it('2. Tier 0 Critical Hazards suppress Tier 1 HERO & Tier 2 Insights, and G-LOC hides ALL directives even during heroTimer > 0', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());

    // Normal hazard during hero banner suppresses hero to docked
    const hazSnap = dir.update(makeInput({ simTime: 1.0, activeHazard: true }), 0.1);
    expect(hazSnap.directive.suppressedByHazard).toBe(true);
    expect(hazSnap.directive.stage).toBe('docked');
    expect(hazSnap.insight.visible).toBe(false);

    // G-LOC blackout during active heroTimer MUST hide directive completely (visible === false)!
    const glocSnap = dir.update(
      makeInput({ simTime: 1.1, activeHazard: true, glocActive: true }),
      0.1
    );
    expect(glocSnap.directive.visible).toBe(false);
    expect(glocSnap.insight.visible).toBe(false);

    // Clear hazards while hero timer still remains -> hero banner smoothly resumes
    const clearSnap = dir.update(
      makeInput({ simTime: 1.2, activeHazard: false, glocActive: false }),
      0.1
    );
    expect(clearSnap.directive.suppressedByHazard).toBe(false);
    expect(clearSnap.directive.stage).toBe('hero');
    expect(clearSnap.directive.visible).toBe(true);
  });

  it('3. Calibration gate transitions fire dominant directives AND still allow Gravity Maneuver directives around Vesper-79', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(
      makeSeed({
        encounterId: 'calibration',
        title: 'LAMINAR CALIBRATION',
        planetName: 'AURELIA-79',
        rivalCount: 0,
        calibrationGateCount: 5,
      })
    );
    for (let i = 0; i < 60; i++) {
      dir.update(
        makeInput({
          simTime: i * 0.1,
          encounterId: 'calibration',
          calibrationGateIndex: 0,
          calibrationGateTotal: 5,
          calibrationGateKind: 'entry',
          calibrationGateLabel: 'GATE 01 // LEVEL TRIM',
        }),
        0.1
      );
    }

    // Even inside calibration, entering Vesper-79's Oberth window triggers GRAVITY MANEUVER!
    const vesperOb = dir.update(
      makeInput({
        simTime: 8.0,
        encounterId: 'calibration',
        calibrationGateIndex: 0,
        calibrationGateTotal: 5,
        calibrationGateKind: 'entry',
        oberthWindow: 0.65,
        oberthMultiplier: 1.6,
        dominantBodyName: 'Vesper-79',
      }),
      0.1
    );
    expect(vesperOb.directive.stage).toBe('hero');
    expect(vesperOb.directive.category).toBe('GRAVITY MANEUVER');
    expect(vesperOb.directive.headline).toContain('VESPER-79');

    // Pass Gate 1 -> Gate 2 (bank) becomes active
    const gate2 = dir.update(
      makeInput({
        simTime: 10.0,
        encounterId: 'calibration',
        calibrationGateIndex: 1,
        calibrationGateTotal: 5,
        calibrationGateKind: 'bank',
        calibrationGateLabel: 'GATE 02 // COORDINATED BANK',
      }),
      0.1
    );
    expect(gate2.directive.stage).toBe('hero');
    expect(gate2.directive.category).toBe('FLIGHT DIRECTIVE');
    expect(gate2.directive.headline).toContain('BANK RIGHT');
    expect(gate2.directive.keyHint).toBe('[D] ROLL RIGHT');
    expect(JSON.stringify(gate2.directive)).not.toMatch(/SALUTE|WHIP|BOOST/i);

    // Complete all 5 gates -> SORTIE COMPLETE gold hero banner
    const done = dir.update(
      makeInput({
        simTime: 25.0,
        encounterId: 'calibration',
        calibrationGateIndex: -1,
        calibrationGateTotal: 5,
        calibrationComplete: true,
      }),
      0.1
    );
    expect(done.directive.stage).toBe('hero');
    expect(done.directive.category).toBe('SORTIE COMPLETE');
    expect(done.directive.tone).toBe('gold');
  });

  it('4. G-LOC Wake-Up Emergency Recovery stays dominant over stall, but yields to GPWS terrain or fresh Ultra-G', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());
    for (let i = 0; i < 60; i++) {
      dir.update(makeInput({ simTime: i * 0.1 }), 0.1);
    }
    const wake = dir.update(
      makeInput({
        simTime: 18.0,
        activeHazard: true,
        terrainHazard: false,
        overGHazard: false,
        glocActive: false,
        alocRecovery: 0.85,
        recentGlocWakeUp: true,
        isStalled: true,
        alpha: 0.32,
      }),
      0.1
    );
    expect(wake.directive.stage).toBe('hero');
    expect(wake.directive.suppressedByHazard).toBe(false);
    expect(wake.directive.category).toBe('EMERGENCY RECOVERY');
    expect(wake.directive.tone).toBe('crimson');
    expect(wake.directive.body).toContain('[W]');

    // Imminent terrain GPWS MUST override Emergency Recovery!
    const terrainOverride = dir.update(
      makeInput({
        simTime: 18.2,
        activeHazard: true,
        terrainHazard: true,
        isStalled: true,
      }),
      0.1
    );
    expect(terrainOverride.directive.suppressedByHazard).toBe(true);
    expect(terrainOverride.directive.stage).toBe('docked');

    // Fresh Ultra-G hazard MUST ALSO override Emergency Recovery (zero overlap)!
    const overGOverride = dir.update(
      makeInput({
        simTime: 18.3,
        activeHazard: true,
        terrainHazard: false,
        overGHazard: true,
        isStalled: false,
      }),
      0.1
    );
    expect(overGOverride.directive.suppressedByHazard).toBe(true);
    expect(overGOverride.directive.stage).toBe('docked');
  });

  it('5. Gravity Zone directives (Oberth Window, Tidal Zero-G Saddle, Binary Chain) trigger cleanly and respect cooldowns', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());
    for (let i = 0; i < 65; i++) {
      dir.update(makeInput({ simTime: i * 0.1 }), 0.1);
    }

    const ob = dir.update(
      makeInput({
        simTime: 12.0,
        oberthWindow: 0.65,
        oberthMultiplier: 1.75,
        dominantBodyName: 'Castor-79',
      }),
      0.1
    );
    expect(ob.directive.stage).toBe('hero');
    expect(ob.directive.category).toBe('GRAVITY MANEUVER');
    expect(ob.directive.headline).toContain('CASTOR-79');

    for (let i = 0; i < 45; i++) {
      dir.update(makeInput({ simTime: 12.1 + i * 0.1 }), 0.1);
    }
    const spamCheck = dir.update(
      makeInput({ simTime: 17.0, oberthWindow: 0.7, dominantBodyName: 'Castor-79' }),
      0.1
    );
    expect(spamCheck.directive.stage).toBe('docked');

    const saddle = dir.update(
      makeInput({ simTime: 18.0, tidalSaddle: 0.78, localG: 0.08 }),
      0.1
    );
    expect(saddle.directive.stage).toBe('hero');
    expect(saddle.directive.tone).toBe('violet');
    expect(saddle.directive.headline).toContain('TIDAL ZERO-G SADDLE');

    for (let i = 0; i < 45; i++) {
      dir.update(makeInput({ simTime: 18.1 + i * 0.1 }), 0.1);
    }
    const chain = dir.update(
      makeInput({
        simTime: 24.0,
        slingshotChain: 2,
        recentSlingshot: true,
        dominantBodyName: 'Pollux-79',
      }),
      0.1
    );
    expect(chain.directive.stage).toBe('hero');
    expect(chain.directive.headline).toContain('BINARY SLINGSHOT CHAIN ×2');
  });

  it('6. Contextual Tier 2 Pilot Insights (including Boost Overheat) never repeat, never interrupt, and obey spacing cooldowns', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());
    for (let i = 0; i < 75; i++) {
      dir.update(makeInput({ simTime: i * 0.1 }), 0.1);
    }

    const ins1 = dir.update(makeInput({ simTime: 8.5, boostOverheated: true }), 0.1);
    expect(ins1.insight.visible).toBe(true);
    expect(ins1.insight.id).toBe('boost_overheat');
    expect(ins1.insight.category).toBe('PILOT TECH');

    // While active, another trigger MUST NOT interrupt it
    const mid = dir.update(makeInput({ simTime: 9.0, groundEffect: 0.7, agl: 22 }), 0.1);
    expect(mid.insight.id).toBe('boost_overheat');

    // Inside spacing cooldown -> no spam
    for (let i = 0; i < 70; i++) {
      dir.update(makeInput({ simTime: 9.1 + i * 0.1, throttleLever: 0 }), 0.1);
    }
    const cool = dir.update(makeInput({ simTime: 16.5, groundEffect: 0.7, agl: 22 }), 0.1);
    expect(cool.insight.visible).toBe(false);

    // Advance past remaining cooldown -> Ground Effect fires while boost_overheat NEVER repeats!
    for (let i = 0; i < 110; i++) {
      dir.update(makeInput({ simTime: 16.6 + i * 0.1, throttleLever: 0 }), 0.1);
    }
    const ins2 = dir.update(
      makeInput({ simTime: 28.0, boostOverheated: true, groundEffect: 0.7, agl: 22 }),
      0.1
    );
    expect(ins2.insight.visible).toBe(true);
    expect(ins2.insight.id).toBe('ground_effect_harvest');
    expect(ins2.insight.category).toBe('WORLD PHYSICS');
  });

  it('7. Combat clearance announces SORTIE COMPLETE once, and NaN/Infinity inputs NEVER leak "NaN" into any formatted string', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed({ rivalCount: 2 }));
    for (let i = 0; i < 60; i++) {
      dir.update(makeInput({ simTime: i * 0.1, aliveRivals: 2, initialRivals: 2 }), 0.1);
    }

    const cleared = dir.update(makeInput({ simTime: 14.0, aliveRivals: 0, initialRivals: 2 }), 0.1);
    expect(cleared.directive.stage).toBe('hero');
    expect(cleared.directive.category).toBe('SORTIE COMPLETE');

    // Wait out hero timer, then fire tidal saddle with NaN localG & custom gate with NaN total!
    for (let i = 0; i < 60; i++) {
      dir.update(makeInput({ simTime: 14.1 + i * 0.1 }), 0.1);
    }
    const nanSaddle = dir.update(
      makeInput({
        simTime: 25.0,
        tidalSaddle: 0.85,
        localG: Number.NaN,
        gLoad: Number.POSITIVE_INFINITY,
        oberthWindow: Number.NaN,
      }),
      Number.NaN
    );
    expect(nanSaddle.directive.headline).not.toContain('NaN');
    expect(nanSaddle.directive.body).not.toContain('NaN');
    expect(Number.isFinite(nanSaddle.directive.progress)).toBe(true);
    expect(Number.isFinite(nanSaddle.insight.progress)).toBe(true);

    // Calibration unknown gate with NaN total must also never emit "NaN"
    dir.resetForEncounter(
      makeSeed({ encounterId: 'calibration', calibrationGateCount: 5, rivalCount: 0 })
    );
    for (let i = 0; i < 6; i++) {
      dir.update(makeInput({ encounterId: 'calibration', calibrationGateIndex: 0 }), 0.1);
    }
    const nanGate = dir.update(
      makeInput({
        simTime: 2.0,
        encounterId: 'calibration',
        calibrationGateIndex: 2,
        calibrationGateTotal: Number.NaN,
        calibrationGateKind: 'custom_ring',
        calibrationGateLabel: 'CUSTOM',
      }),
      0.1
    );
    expect(nanGate.directive.dockLabel).not.toContain('NaN');
    expect(nanGate.directive.headline).not.toContain('NaN');
  });
});

describe('Live pitch guidance', () => {
  it('updates both calibration gates, even during a paused hero and a paged instructor call', () => {
    const dir = new DirectiveDirector();
    const rings = ENCOUNTERS.find(e => e.id === 'calibration')!.calibrationRings!;
    dir.resetForEncounter(makeSeed({ encounterId: 'calibration', calibrationGateCount: rings.length }));
    for (let i = 0; i < 3; i++) dir.update(makeInput(), 0.2);
    for (const index of [2, 3]) {
      const gate = rings[index];
      const input = makeInput({ encounterId: 'calibration', calibrationGateIndex: index, calibrationGateKind: gate.kind });
      const view = dir.update(input, 0.1).directive;
      const progress = view.progress;
      const caption = new RadioCaption();
      caption.tune(instructorTemplate(gate.instructorPrompt!), 6);
      let page = caption.advance(0);
      while (page && !page.includes('{')) page = caption.advance(0.2);
      for (const invertPitch of [false, true, false]) {
        const key = (index === 2) === invertPitch ? 'W' : 'S';
        dir.update({ ...input, invertPitch }, 0);
        expect(view.progress).toBe(progress);
        expect(view.keyHint).toContain(`[${key}]`);
        if (index === 3) expect(view.body).toContain(`[${key}]`);
        expect(pitchText(caption.advance(0), invertPitch)).toContain(index === 2 ? `(${key})` : `push ${key}`);
      }
    }
    expect(pitchText(instructorTemplate('Heading (W) or (S)'), true)).toBe('Heading (W) or (S)');
  });

  it('refreshes a live greyout insight, then follows wing incidence through wake and reattachment', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());
    for (let i = 0; i < 31; i++) dir.update(makeInput({ greyoutLevel: 0.4 }), 0.25);
    const { insight, directive } = dir.getSnapshot();
    expect(insight.keyHint).toContain('[W]');
    const input = makeInput({ invertPitch: true, alpha: 0.3, isStalled: true });
    dir.update(input, 0);
    expect(insight.keyHint).toContain('[S]');
    expect(insight.body).toContain('[S]');
    dir.update({ ...input, recentGlocWakeUp: true }, 0.1);
    expect(directive.body).toContain('NOSE DOWN [S]');
    dir.update({ ...input, invertPitch: false }, 0);
    expect(directive.body).toContain('NOSE DOWN [W]');
    dir.update({ ...input, alpha: -0.3 }, 0.1);
    expect(directive.body).toContain('NOSE UP [W]');
    dir.update({ ...input, alpha: 0.01 }, 0.1);
    expect(directive.body).toContain('CENTER');
    dir.update({ ...input, isStalled: false }, 0.1);
    expect(directive.body + directive.keyHint).not.toMatch(/STALL|\[[WS]\]/);
  });
});

describe('One helmet channel', () => {
  it('holds recovery over a new gate and R, yields to terrain and then delivers the pending gate', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed({ encounterId: 'calibration', calibrationGateCount: 5 }));
    const input = makeInput({ encounterId: 'calibration', calibrationGateIndex: 0, calibrationGateTotal: 5 });
    for (let i = 0; i < 6; i++) dir.update(input, 0.1);
    const wake = dir.update({ ...input, recentGlocWakeUp: true }, 0.1);
    const gate = { ...input, calibrationGateIndex: 1, calibrationGateKind: 'bank', alocRecovery: 0.8 };
    for (let i = 0; i < 43; i++) {
      const terrain = i === 2;
      dir.update({ ...gate, terrainHazard: terrain, activeHazard: terrain, oberthWindow: 0.8 }, 0.1);
      expect(wake.directive.category).toBe('EMERGENCY RECOVERY');
      expect(helmetChannel(wake, terrain ? 'TERRAIN' : '', 'course', 'bearing', false, true))
        .toBe(terrain ? 'hazard' : 'directive');
    }
    dir.update({ ...gate, alocRecovery: 0 }, 0.2);
    expect(wake.directive.headline).toContain('GATE 02');
    expect(wake.directive.stage).toBe('hero');
  });

  it('interrupts live guidance, radio and insights on a hazard and strips the overlay in Pure Flow', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());
    const snapshot = dir.update(makeInput(), 0.1);
    expect(helmetChannel(snapshot, '', '', 'radio', false)).toBe('directive');
    expect(helmetChannel(snapshot, '', 'Release', 'radio', false)).toBe('guidance');
    expect(helmetChannel(snapshot, 'STALL', 'Release', 'radio', false)).toBe('hazard');
    expect(helmetChannel(snapshot, 'STALL', 'Release', 'radio', true)).toBe('off');
    for (let i = 0; i < 80; i++) dir.update(makeInput({ recentThrottleDetent: true }), 0.1);
    expect(helmetChannel(snapshot, '', '', 'radio', false)).toBe('radio');
    expect(helmetChannel(snapshot, '', '', '', false)).toBe('insight');
  });

  it('keeps requested vectors above routine depth or transit, below hazards and off in Pure Flow', () => {
    const dir = new DirectiveDirector();
    dir.resetForEncounter(makeSeed());
    const snapshot = dir.update(makeInput(), 0.1);
    const radio = new RadioCaption();
    radio.tune('DEPTH 33M • BED 25M', 3, true, true);
    radio.tune('ambient', 5);
    const report = radio.advance(1);
    expect(report).toBe('DEPTH 33M • BED 25M');
    expect(helmetChannel(snapshot, '', 'Current', report, false, radio.requested)).toBe('radio');
    expect(helmetChannel(snapshot, 'SEABED', 'Current', report, false, radio.requested)).toBe('hazard');
    expect(helmetChannel(snapshot, '', '→ ORION', report, true, radio.requested)).toBe('off');
    expect(radio.advance(2)).toBe('');
    expect(radio.requested).toBe(false);
  });

  it('drops a stale vector across entry, changing lessons, breach and handoff', () => {
    const radio = new RadioCaption();
    const flight = createFlight('twin_mirrors');
    radio.advance(0, flight);
    for (const change of [
      () => { flight.medium = 'submerged'; },
      () => { flight.cue = 'PULL UP AT VENT'; },
      () => { flight.medium = 'breaching'; },
      () => { flight.destination = 'roche_slingshot'; },
      () => { flight.medium = 'air'; },
      () => { flight.transit = 0.03; },
      () => { flight.transit = 0; },
      () => { flight.world = 'roche_slingshot'; },
    ]) {
      radio.tune('previous vector', 4, true, true);
      expect(radio.advance(0.1, flight)).toBe('previous vector');
      change();
      expect(radio.advance(0.1, flight)).toBe('');
      expect(radio.requested).toBe(false);
    }
  });

  it('pages captions on flight time, pauses, replaces and clears without stale words', () => {
    const radio = new RadioCaption();
    radio.tune('A'.repeat(72) + ' second', 6);
    expect(radio.advance(2.9)).toBe('A'.repeat(72));
    expect(radio.advance(0)).toBe('A'.repeat(72));
    expect(radio.advance(0.1)).toBe('second');
    expect(radio.advance(3)).toBe('');
    radio.tune('new', 5, false);
    expect(radio.advance(0)).toBe('new');
    expect(radio.squelch).toBe(false);
    radio.clear();
    expect(radio.advance(0)).toBe('');
  });
});
