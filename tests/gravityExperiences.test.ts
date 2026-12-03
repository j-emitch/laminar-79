import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import {
  createTidalSaddleProbe,
  GravityField,
  getDefaultSystem,
  type PlanetarySystemDef,
} from '../src/sim/gravity';
import { vLen, vec3 } from '../src/sim/math';
import { TerrainField } from '../src/sim/terrain';

function makeBinarySystem(): PlanetarySystemDef {
  return {
    ...getDefaultSystem(),
    planetName: 'ORION-79 TEST',
    surfaceGravity: 6.67,
    orbitingBodies: [
      {
        id: 'castor_79',
        name: 'Castor-79',
        appearance: 'disco_moon',
        radius: 74,
        mu: 5.4e5,
        softeningRadius: 88,
        orbitCenter: vec3(-120, 380, -140),
        orbitRadius: 0,
        orbitSpeed: 0,
        orbitPhase: 0,
        orbitTilt: 0,
        hasRings: true,
        ringInnerRatio: 1.32,
        ringOuterRatio: 2.02,
        primaryColor: 0xe0d4ff,
        atmosphereColor: 0x00f5ff,
        ringColor: 0xffd166,
        periapsisShellRadius: 215,
      },
      {
        id: 'pollux_79',
        name: 'Pollux-79',
        appearance: 'aurelia_amber',
        radius: 68,
        mu: 5.2e5,
        softeningRadius: 84,
        orbitCenter: vec3(120, 380, -140),
        orbitRadius: 0,
        orbitSpeed: 0,
        orbitPhase: 0,
        orbitTilt: 0,
        hasRings: true,
        ringInnerRatio: 1.34,
        ringOuterRatio: 2.08,
        primaryColor: 0xffd166,
        atmosphereColor: 0xff9f1c,
        ringColor: 0xfff3c4,
        periapsisShellRadius: 210,
      },
    ],
  };
}

describe('Item C — Expanded Gravity-Well, Tidal Zero-G Saddle & Binary Slingshot Experiences', () => {
  it('1. Twin overhead moons create a genuine micro-G L1 Tidal Saddle pocket and strong binary tidal gradient', () => {
    const grav = new GravityField(makeBinarySystem());
    // Sweep vertically beneath the twin moons (x=0, z=-140) to locate the exact L1 micro-G cancellation saddle!
    let bestSaddle = grav.sample(vec3(0, 120, -140));
    for (let y = 50; y <= 280; y += 5) {
      const s = grav.sample(vec3(0, y, -140));
      if (s.localG < bestSaddle.localG) bestSaddle = s;
    }
    expect(bestSaddle.localG).toBeLessThan(0.25);
    expect(bestSaddle.tidalSaddleFactor).toBeGreaterThan(0.65);
    expect(bestSaddle.binaryTidalStrength).toBeGreaterThan(0.4);
    expect(bestSaddle.activeWellCount).toBe(2);

    // Far away from both moons -> pure planetary surface gravity with zero tidal saddle
    const open = grav.sample(vec3(2000, 200, 2000));
    expect(open.tidalSaddleFactor).toBe(0);
    expect(open.binaryTidalStrength).toBe(0);
    expect(open.activeWellCount).toBe(0);
  });

  it('2. Oberth periapsis window & local circular orbital speed scale accurately inside periapsis shells and vanish outside', () => {
    const grav = new GravityField(makeBinarySystem());
    // Deep inside Castor-79 periapsis shell (110m from center, radius 74m, shell 215m)
    const inner = grav.sample(vec3(-120 + 110, 380, -140));
    // Near outer edge of periapsis shell (195m from center)
    const outer = grav.sample(vec3(-120 + 195, 380, -140));
    // Well outside shell
    const far = grav.sample(vec3(-120 - 500, 380, -140));

    expect(inner.inPeriapsisSlingshotZone).toBe(true);
    expect(inner.oberthWindowFactor!).toBeGreaterThan(0.65);
    expect(inner.dominantBodyCircularSpeed!).toBeGreaterThan(20);
    expect(outer.inPeriapsisSlingshotZone).toBe(true);
    expect(outer.oberthWindowFactor!).toBeLessThan(inner.oberthWindowFactor!);
    expect(far.inPeriapsisSlingshotZone).toBe(false);
    expect(far.oberthWindowFactor).toBe(0);
  });

  it('3. Boosting tangentially inside periapsis delivers live oberthMultiplier > 1.45 and stronger ΔV, while idle or radial passes stay at 1.0', () => {
    const runWellPass = (mode: 'cruise' | 'boost' | 'idle' | 'radial') => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: `oberth_mult_${mode}`,
        title: 'Oberth Multiplier',
        subtitle: '',
        bpm: 122,
        shearLayers: [],
        thermals: [],
        planetarySystem: makeBinarySystem(),
        spawns: [
          {
            id: 'player',
            name: 'Pilot',
            isPlayer: true,
            tier: 'velvet_saucer',
            upgrades: {
              governorStripped: false,
              counterRotatingRotor: true,
              harmonicCapacitor: false,
              vortexSculptor: false,
            },
            pos: mode === 'radial' ? vec3(-245, 380, -140) : vec3(-230, 380, -20),
            vel: mode === 'radial' ? vec3(75, 0, 0) : vec3(0, 0, -80),
            autoTrim: mode !== 'idle',
          },
        ],
      });
      const p = sim.getPlayer()!;
      if (mode === 'idle') {
        p.controls.throttle = 0;
        p.controls.throttleLever = 0;
      }
      const keys = {
        ...createEmptyRawKeys(),
        throttleMode: 'persistent' as const,
        boost: mode === 'boost' || mode === 'radial',
        throttleCut: mode === 'idle',
      };
      let peakMult = 1;
      let peakSpd = 0;
      const steps = mode === 'radial' ? 40 : 180;
      for (let i = 0; i < steps; i++) {
        const sig = sim.step({ player: keys }, FIXED_DT);
        peakMult = Math.max(peakMult, sig.playerOberthMultiplier ?? 1);
        peakSpd = Math.max(peakSpd, vLen(sim.getPlayer()!.vel));
      }
      return { peakMult, peakSpd };
    };

    const cruise = runWellPass('cruise');
    const boost = runWellPass('boost');
    const idle = runWellPass('idle');
    const radial = runWellPass('radial');
    expect(boost.peakMult).toBeGreaterThan(1.45);
    expect(boost.peakSpd).toBeGreaterThan(cruise.peakSpd + 6);
    expect(idle.peakMult).toBe(1.0);
    expect(radial.peakMult).toBe(1.0);
  });

  it('4. Hopping between Castor-79 and Pollux-79 builds a Binary Slingshot Chain, awards bonus Honor & refills Boost to 100%', () => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'binary_chain_test',
      title: 'Binary Chain',
      subtitle: '',
      bpm: 122,
      shearLayers: [],
      thermals: [],
      planetarySystem: makeBinarySystem(),
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: true,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: vec3(-240, 380, -140), // Tangent skim of Castor-79
          vel: vec3(0, 0, -82),
          autoTrim: true,
        },
      ],
    });
    const player = sim.getPlayer()!;
    const keys = { ...createEmptyRawKeys(), throttleMode: 'persistent' as const };
    const sig1 = sim.step({ player: keys }, FIXED_DT);
    expect(sig1.recentSlingshot).toBe(true);
    expect(sig1.playerSlingshotChain).toBe(1);
    const honorAfterFirst = sim.encounter.honorScore;

    // Drain boost capacitor partially, advance past 1.2s global debounce, then skim Pollux-79!
    player._propulsion!.boostCharge = 0.3;
    for (let i = 0; i < 160; i++) {
      // Hold open-space position during debounce
      player.pos = vec3(0, 800, 800);
      player.vel = vec3(0, 0, -82);
      sim.step({ player: keys }, FIXED_DT);
    }
    player._propulsion!.boostCharge = 0.35;
    player.pos = vec3(240, 380, -140); // Tangent skim of Pollux-79!
    player.vel = vec3(0, 0, -82);
    const sig2 = sim.step({ player: keys }, FIXED_DT);

    expect(sig2.recentSlingshot).toBe(true);
    expect(sig2.playerSlingshotChain).toBe(2);
    expect(sim.encounter.honorScore).toBeGreaterThanOrEqual(honorAfterFirst + 12);
    expect(player._propulsion!.boostCharge).toBe(1.0);
  });

  it('5. Tidal Zero-G Saddle passively accelerates Boost capacitor recharge without burning boost', () => {
    const runSaddleRegen = (inSaddle: boolean) => {
      const sim = new FluidSimEngine(1979);
      sim.initWorld({
        encounterId: 'saddle_regen_test',
        title: 'Saddle Regen',
        subtitle: '',
        bpm: 122,
        shearLayers: [],
        thermals: [],
        planetarySystem: makeBinarySystem(),
        spawns: [
          {
            id: 'player',
            name: 'Pilot',
            isPlayer: true,
            tier: 'sol_drifter',
            upgrades: {
              governorStripped: false,
              counterRotatingRotor: false,
              harmonicCapacitor: false,
              vortexSculptor: false,
            },
            pos: inSaddle ? vec3(0, 260, -140) : vec3(2200, 260, 2200),
            vel: vec3(0, 0, -68),
            autoTrim: true,
          },
        ],
      });
      const p = sim.getPlayer()!;
      p._propulsion!.boostCharge = 0.25;
      for (let i = 0; i < 60; i++) {
        if (inSaddle) {
          p.pos = vec3(0, 260, -140);
        }
        sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent' } }, FIXED_DT);
      }
      return p._propulsion!.boostCharge;
    };

    const openCharge = runSaddleRegen(false);
    const saddleCharge = runSaddleRegen(true);
    expect(saddleCharge).toBeGreaterThan(openCharge + 0.05);
  });

  it('6. New ROCHE SLINGSHOT mission has twin counter-orbiting moons, valid waterfalls & clean 240-tick simulation', () => {
    const roche = ENCOUNTERS.find((e) => e.id === 'roche_slingshot');
    expect(roche).toBeDefined();
    expect(roche!.planetarySystem.orbitingBodies.length).toBe(2);
    expect(roche!.planetarySystem.orbitingBodies[0].orbitSpeed * roche!.planetarySystem.orbitingBodies[1].orbitSpeed).toBeLessThan(0);

    const terrain = new TerrainField(roche!.terrainConfig);
    expect(terrain.placeWaterfallsForBiome().length).toBeGreaterThanOrEqual(2);

    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: roche!.id,
      title: roche!.title,
      subtitle: roche!.subtitle,
      bpm: roche!.bpm,
      shearLayers: roche!.shearLayers,
      thermals: roche!.thermals,
      terrainConfig: roche!.terrainConfig,
      climateConfig: roche!.climateConfig,
      planetarySystem: roche!.planetarySystem,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: roche!.recommendedTier,
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: true,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: roche!.playerSpawnPos,
          vel: roche!.playerSpawnVel,
          autoTrim: true,
        },
      ],
    });
    for (let i = 0; i < 240; i++) {
      const sig = sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent' } }, FIXED_DT);
      expect(Number.isFinite(sig.playerLocalG ?? 1)).toBe(true);
      expect(Number.isFinite(sig.playerOberthMultiplier ?? 1)).toBe(true);
      expect(Number.isFinite(sig.playerTidalSaddle ?? 0)).toBe(true);
    }
  });

  it('7. GravityField.sample enforces <= 3.12g cap and stays strictly finite under NaN/Infinity inputs', () => {
    const grav = new GravityField(makeBinarySystem());
    const bad = grav.sample(vec3(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY));
    expect(Number.isFinite(bad.localG)).toBe(true);
    expect(bad.localG).toBeLessThanOrEqual(3.12);
    expect(Number.isFinite(bad.tidalSaddleFactor!)).toBe(true);
    expect(Number.isFinite(bad.oberthWindowFactor!)).toBe(true);
    expect(Number.isFinite(bad.binaryTidalStrength!)).toBe(true);
  });

  it('8. ROCHE SLINGSHOT twin moons maintain strict core + ring separation and terrain clearance across a full 120s orbital sweep', () => {
    const roche = ENCOUNTERS.find((e) => e.id === 'roche_slingshot')!;
    const grav = new GravityField(roche.planetarySystem);
    const terrain = new TerrainField(roche.terrainConfig);
    const [def0, def1] = roche.planetarySystem.orbitingBodies;
    const minRingSum = def0.radius * def0.ringOuterRatio + def1.radius * def1.ringOuterRatio;

    let minCenterSep = Number.POSITIVE_INFINITY;
    let minTerrainClearance = Number.POSITIVE_INFINITY;
    for (let t = 0; t <= 120; t += 0.25) {
      grav.step(t);
      const b0 = grav.bodies[0];
      const b1 = grav.bodies[1];
      const sep = Math.hypot(b1.pos.x - b0.pos.x, b1.pos.y - b0.pos.y, b1.pos.z - b0.pos.z);
      if (sep < minCenterSep) minCenterSep = sep;

      for (const b of grav.bodies) {
        const gH = terrain.heightAt(b.pos.x, b.pos.z);
        const clr = b.pos.y - b.radius - gH;
        if (clr < minTerrainClearance) minTerrainClearance = clr;
      }
    }
    expect(minCenterSep).toBeGreaterThan(minRingSum + 40);
    expect(minTerrainClearance).toBeGreaterThan(80);
  });

  it('9. GravityField.findTidalSaddle locates physically verified micro-G pockets (factor > 0.25) and reports found=false when none exist', () => {
    const binaryGrav = new GravityField(makeBinarySystem());
    const probe = createTidalSaddleProbe();
    binaryGrav.findTidalSaddle(probe, 95);
    expect(probe.found).toBe(true);
    expect(probe.factor).toBeGreaterThan(0.25);

    const verified = binaryGrav.sample(vec3(probe.x, probe.y, probe.z));
    expect(verified.tidalSaddleFactor!).toBeGreaterThan(0.25);
    expect(verified.localG).toBeLessThan(0.6);

    // No orbiting moons -> no L1/tidal saddle should be falsely reported
    const emptySys: PlanetarySystemDef = {
      ...getDefaultSystem(),
      orbitingBodies: [],
    };
    const emptyGrav = new GravityField(emptySys);
    emptyGrav.findTidalSaddle(probe, 95);
    expect(probe.found).toBe(false);
    expect(probe.factor).toBe(0);
  });

  it('10. Across ALL campaign encounters (120s sweep), findTidalSaddle stays >= 50m AGL, locates true micro-G (<0.08g) on ROCHE SLINGSHOT, and slingshot honor descriptions have no duplicate (+Honor) suffix', () => {
    const probe = createTidalSaddleProbe();
    let rocheBestLocalG = Number.POSITIVE_INFINITY;

    for (const enc of ENCOUNTERS) {
      const grav = new GravityField(enc.planetarySystem);
      const terrain = new TerrainField(enc.terrainConfig);
      for (let t = 0; t <= 120; t += 0.5) {
        grav.step(t);
        grav.findTidalSaddle(probe, 105, terrain);
        if (probe.found) {
          const agl = probe.y - terrain.heightAt(probe.x, probe.z);
          expect(agl).toBeGreaterThanOrEqual(50);
          if (enc.id === 'roche_slingshot' && probe.localG < rocheBestLocalG) {
            rocheBestLocalG = probe.localG;
          }
        }
      }
    }
    expect(rocheBestLocalG).toBeLessThan(0.08);

    // Verify orbital_slingshot honor event descriptions never bake a redundant (+X Honor) suffix
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      encounterId: 'honor_desc_check',
      title: 'Honor Desc Check',
      subtitle: '',
      bpm: 122,
      shearLayers: [],
      thermals: [],
      planetarySystem: makeBinarySystem(),
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'velvet_saucer',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: true,
            harmonicCapacitor: false,
            vortexSculptor: false,
          },
          pos: vec3(-240, 380, -140),
          vel: vec3(0, 0, -82),
          autoTrim: true,
        },
      ],
    });
    sim.step({ player: { ...createEmptyRawKeys(), throttleMode: 'persistent' } }, FIXED_DT);
    const evt = sim.encounter.honorEvents.find((e) => e.kind === 'orbital_slingshot');
    expect(evt).toBeDefined();
    expect(evt!.description).not.toMatch(/Honor\)/i);
  });

  it('11. Temporal stability: findTidalSaddle with pilot reference tracks smoothly over 60s on ROCHE SLINGSHOT & TWIN MIRRORS with <= 2 large jumps', () => {
    const probe = createTidalSaddleProbe();
    for (const encId of ['roche_slingshot', 'twin_mirrors'] as const) {
      const enc = ENCOUNTERS.find((e) => e.id === encId)!;
      const grav = new GravityField(enc.planetarySystem);
      const terrain = new TerrainField(enc.terrainConfig);
      const refPos = enc.playerSpawnPos;
      let prevX = 0;
      let prevY = 0;
      let prevZ = 0;
      let hadPrev = false;
      let largeJumps = 0;
      let bestLocalG = Number.POSITIVE_INFINITY;

      for (let i = 0; i <= 600; i++) {
        const t = i * 0.1;
        grav.step(t);
        grav.findTidalSaddle(probe, 105, terrain, refPos.x, refPos.y, refPos.z);
        if (probe.found) {
          const agl = probe.y - terrain.heightAt(probe.x, probe.z);
          expect(agl).toBeGreaterThanOrEqual(50);
          if (probe.localG < bestLocalG) bestLocalG = probe.localG;
          if (hadPrev) {
            const jump = Math.hypot(probe.x - prevX, probe.y - prevY, probe.z - prevZ);
            if (jump > 75) largeJumps++;
          }
          prevX = probe.x;
          prevY = probe.y;
          prevZ = probe.z;
          hadPrev = true;
        }
      }
      expect(largeJumps).toBeLessThanOrEqual(2);
      if (encId === 'roche_slingshot') {
        expect(bestLocalG).toBeLessThan(0.05);
      }
    }
  });
});
