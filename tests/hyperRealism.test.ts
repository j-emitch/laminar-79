import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiscoSynthAudio } from '../src/audio/discoSynth';
import { ENCOUNTERS } from '../src/campaign/encounters';
import {
  cycleGlobalCrtMode,
  getGlobalCrtMode,
  setGlobalCrtMode,
  setGlobalCrtTacticalContext,
  type CrtTacticalContext,
} from '../src/cockpit/crtDisplay';
import { computeHelmetNdcBounds } from '../src/cockpit/helmetVisor';
import { BladeElementAero } from '../src/sim/aero';
import {
  CLOUD_WIND_VX,
  CLOUD_WIND_VZ,
  getClimatePreset,
  getSharedCloudCells,
  sampleCloudDensity,
  type WorldClimateId,
} from '../src/sim/climate';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { FlowField } from '../src/sim/flowField';
import { vec3, type Vec3 } from '../src/sim/math';
import { TerrainField, type ScenicLandmarkKind } from '../src/sim/terrain';
import type { AircraftState, CraftUpgrades, FlowSample, SimSignals } from '../src/sim/types';

const TEST_UPGRADES: CraftUpgrades = {
  governorStripped: true,
  counterRotatingRotor: false,
  harmonicCapacitor: false,
  vortexSculptor: false,
};

function hasUnobstructedRay(
  terrain: TerrainField,
  from: Vec3,
  to: Vec3,
  samples = 48,
  toleranceM = 0.5
): { clear: boolean; maxOcclusion: number } {
  let maxOcclusion = 0;
  for (let i = 1; i < samples; i++) {
    const t = i / samples;
    if (t < 0.05 || t > 0.94) continue;
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;
    const z = from.z + (to.z - from.z) * t;
    const groundY = terrain.heightAt(x, z);
    const occ = groundY - y;
    if (occ > maxOcclusion) {
      maxOcclusion = occ;
    }
  }
  return { clear: maxOcclusion <= toleranceM, maxOcclusion };
}

function collectTsFiles(dir: string, out: string[] = []): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function createTestSolDrifter(pos: Vec3, vel: Vec3): { sim: FluidSimEngine; craft: AircraftState } {
  const sim = new FluidSimEngine(79);
  sim.initWorld({
    encounterId: 'hyper_realism_aero_test',
    title: 'Aero Lab',
    subtitle: '',
    bpm: 120,
    shearLayers: [],
    thermals: [],
    spawns: [
      {
        id: 'player',
        name: 'Sol-Drifter',
        isPlayer: true,
        tier: 'sol_drifter',
        upgrades: TEST_UPGRADES,
        pos,
        vel,
      },
    ],
  });
  return { sim, craft: sim.getPlayer()! };
}

describe('LAMINAR // 79 — Round 6 Hyper-Realism Mathematical Proof Suite', () => {
  it('1. Helmet FOV & aspect-ratio invariance across 4:3, 16:10, 16:9, 21:9 × 84°..104° FOV', () => {
    const aspects = [
      { label: '4:3', value: 4 / 3 },
      { label: '16:10', value: 16 / 10 },
      { label: '16:9', value: 16 / 9 },
      { label: '21:9', value: 21 / 9 },
    ];
    const fovs = [84, 86, 96, 104];
    const baseline = computeHelmetNdcBounds(86, 16 / 10);

    for (const aspect of aspects) {
      for (const fov of fovs) {
        const b = computeHelmetNdcBounds(fov, aspect.value);

        // Peripheral visor-port aperture spans >= 92% of viewport width & height
        expect(b.innerLeftNdc, `${aspect.label}@${fov}deg innerLeftNdc`).toBeLessThanOrEqual(-0.92);
        expect(b.innerRightNdc, `${aspect.label}@${fov}deg innerRightNdc`).toBeGreaterThanOrEqual(0.92);
        expect(b.innerTopNdc, `${aspect.label}@${fov}deg innerTopNdc`).toBeGreaterThanOrEqual(0.92);
        expect(b.innerBottomNdc, `${aspect.label}@${fov}deg innerBottomNdc`).toBeLessThanOrEqual(-0.91);

        // Oxygen-mask nose crest stays strictly in extreme lower sill (never touches CRT/yoke!)
        expect(b.noseCrestNdcY, `${aspect.label}@${fov}deg noseCrestNdcY`).toBeLessThanOrEqual(-0.87);

        // Optical collimated warning bezel arcs locked cleanly in [0.84, 0.93] NDC
        expect(b.warnArcNdcX, `${aspect.label}@${fov}deg warnArcNdcX`).toBeGreaterThanOrEqual(0.84);
        expect(b.warnArcNdcX, `${aspect.label}@${fov}deg warnArcNdcX`).toBeLessThanOrEqual(0.93);

        // Boom-mic capsule tip tucked strictly in lower-left periphery
        expect(b.boomTipNdcX, `${aspect.label}@${fov}deg boomTipNdcX`).toBeLessThan(-0.55);
        expect(b.boomTipNdcY, `${aspect.label}@${fov}deg boomTipNdcY`).toBeLessThan(-0.78);

        // Visor dome overscans viewport cleanly & open viewport fraction stays panoramic
        expect(b.visorMinSpanNdc).toBeGreaterThanOrEqual(1.12);
        expect(b.openAreaFraction).toBeGreaterThan(0.80);

        // Exact dynamic FOV/aspect invariance relative to baseline
        expect(Math.abs(b.innerLeftNdc - baseline.innerLeftNdc)).toBeLessThan(1e-5);
        expect(Math.abs(b.innerRightNdc - baseline.innerRightNdc)).toBeLessThan(1e-5);
        expect(Math.abs(b.innerTopNdc - baseline.innerTopNdc)).toBeLessThan(1e-5);
        expect(Math.abs(b.innerBottomNdc - baseline.innerBottomNdc)).toBeLessThan(1e-5);
        expect(Math.abs(b.noseCrestNdcY - baseline.noseCrestNdcY)).toBeLessThan(1e-5);
        expect(Math.abs(b.boomTipNdcX - baseline.boomTipNdcX)).toBeLessThan(1e-5);
        expect(Math.abs(b.boomTipNdcY - baseline.boomTipNdcY)).toBeLessThan(1e-5);
      }
    }
  });

  it('2. All 5 worlds: submerged Pelagia lagoon landmarks, clear flyable arches, and forward-FOV spawn waterfalls', () => {
    const requiredBiomes = [
      'aurelia_mesa',
      'calypso_canyon',
      'saturnia_spires',
      'hyperion_trench',
      'orrery_lab',
    ] as const;

    const archKindsFound = new Set<ScenicLandmarkKind>();
    const archKinds: ReadonlySet<ScenicLandmarkKind> = new Set([
      'ice_arch',
      'karst_bridge',
      'sea_arch',
      'desert_arch',
    ]);

    for (const biome of requiredBiomes) {
      const encounter = ENCOUNTERS.find((e) => e.terrainConfig.biome === biome);
      expect(encounter, `Encounter for biome ${biome}`).toBeDefined();
      const terrain = new TerrainField(encounter!.terrainConfig);
      const spawn = encounter!.playerSpawnPos;
      const landmarks = terrain.placeLandmarksForBiome();
      const waterfalls = terrain.placeWaterfallsForBiome();

      expect(landmarks.length, `${biome} landmarks`).toBeGreaterThan(0);
      expect(waterfalls.length, `${biome} waterfalls`).toBeGreaterThan(0);

      // Pelagia-54 open submerged coral lagoon check for sea arch & offshore rig
      if (biome === 'saturnia_spires') {
        const waterY = terrain.config.waterLevel ?? 42;
        const seaArch = landmarks.find((lm) => lm.id === 'pelagia_sea_arch_2');
        const oceanRig = landmarks.find((lm) => lm.id === 'pelagia_ocean_rig_1');
        expect(seaArch, 'pelagia_sea_arch_2 present').toBeDefined();
        expect(oceanRig, 'pelagia_ocean_rig_1 present').toBeDefined();

        for (const lm of [seaArch!, oceanRig!]) {
          const centerBed = terrain.heightAt(lm.pos.x, lm.pos.z);
          expect(centerBed, `${lm.id} center seabed`).toBeLessThan(waterY - 2.0);
          for (const off of [-16, 16]) {
            const bedX = terrain.heightAt(lm.pos.x + off, lm.pos.z);
            const bedZ = terrain.heightAt(lm.pos.x, lm.pos.z + off);
            expect(bedX, `${lm.id} seabed X+${off}`).toBeLessThan(waterY - 2.0);
            expect(bedZ, `${lm.id} seabed Z+${off}`).toBeLessThan(waterY - 2.0);
          }
        }
      }

      // Verify ALL flyable arches have unobstructed sky under keystone and zero buried inner span
      for (const lm of landmarks) {
        if (!archKinds.has(lm.kind)) continue;
        archKindsFound.add(lm.kind);

        const keystoneY = lm.pos.y + lm.height;
        const cy = Math.cos(lm.yaw);
        const sy = Math.sin(lm.yaw);
        for (const frac of [-0.24, 0, 0.24]) {
          const lx = frac * lm.span;
          const wx = lm.pos.x + lx * cy;
          const wz = lm.pos.z - lx * sy;
          const groundY = terrain.heightAt(wx, wz);
          const clearance = keystoneY - groundY;
          expect(
            clearance,
            `${biome}/${lm.id} (${lm.kind}) inner clearance at frac=${frac}`
          ).toBeGreaterThanOrEqual(18);
        }
      }

      // Verify every world (especially Calypso-4!) has unobstructed forward-FOV waterfalls from spawn
      let forwardUnobstructedCount = 0;
      for (const wf of waterfalls) {
        const dx = wf.topPos.x - spawn.x;
        const dz = wf.topPos.z - spawn.z;
        const horizDist = Math.hypot(dx, dz);
        const azDeg = Math.abs((Math.atan2(dx, -dz) * 180) / Math.PI);
        const toSpawnX = -dx / Math.max(1e-5, horizDist);
        const toSpawnZ = -dz / Math.max(1e-5, horizDist);
        const faceDot = wf.facingDir.x * toSpawnX + wf.facingDir.z * toSpawnZ;

        // Plunging curtain must stay clear of cliff rock across the drop
        const profile = terrain.sampleWaterfallClearProfile(wf, 12);
        const midSamples = profile.filter((s) => s.v >= 0.15 && s.v <= 0.85);
        expect(midSamples.length).toBeGreaterThan(0);
        for (const s of midSamples) {
          expect(s.clearanceY, `${biome}/${wf.id} curtain clearance at v=${s.v.toFixed(2)}`).toBeGreaterThan(0);
        }

        if (azDeg <= 42 && faceDot > 0.55) {
          const midTarget = vec3(
            wf.topPos.x + wf.facingDir.x * 12,
            wf.topPos.y - wf.dropHeight * 0.45,
            wf.topPos.z + wf.facingDir.z * 12
          );
          const topTarget = vec3(
            wf.topPos.x + wf.facingDir.x * 6,
            wf.topPos.y,
            wf.topPos.z + wf.facingDir.z * 6
          );
          const midLos = hasUnobstructedRay(terrain, spawn, midTarget);
          const topLos = hasUnobstructedRay(terrain, spawn, topTarget);
          if (midLos.clear && topLos.clear) {
            forwardUnobstructedCount++;
          }
        }
      }

      expect(
        forwardUnobstructedCount,
        `${biome} unobstructed forward-FOV (|az|<=42deg, faceDot>0.55) waterfalls from spawn`
      ).toBeGreaterThanOrEqual(biome === 'calypso_canyon' ? 2 : 1);
    }

    // Confirm all 4 flyable arch types were verified across the 5 worlds
    expect(archKindsFound.has('ice_arch')).toBe(true);
    expect(archKindsFound.has('karst_bridge')).toBe(true);
    expect(archKindsFound.has('sea_arch')).toBe(true);
    expect(archKindsFound.has('desert_arch')).toBe(true);
  });

  it('3. Unified cloud field maintains exact Lagrangian advection sync at (+5.2, +2.4) m/s across all climates', () => {
    expect(CLOUD_WIND_VX).toBeCloseTo(5.2, 6);
    expect(CLOUD_WIND_VZ).toBeCloseTo(2.4, 6);

    const climateIds: WorldClimateId[] = [
      'alpine_mountains',
      'tropical_jungle',
      'open_ocean',
      'arid_desert',
      'grand_traverse',
    ];

    for (const id of climateIds) {
      const climate = getClimatePreset(id);
      const cells = getSharedCloudCells(climate);
      const strataPresent = new Set(cells.map((c) => c.stratum));
      expect(strataPresent.has(0), `${id} stratum 0`).toBe(true);
      expect(strataPresent.has(1), `${id} stratum 1`).toBe(true);
      expect(strataPresent.has(2), `${id} stratum 2`).toBe(true);

      const primaryCell = cells.find((c) => c.stratum === 0)!;
      const t0 = 12.5;
      const p0 = vec3(
        primaryCell.cx + CLOUD_WIND_VX * t0,
        primaryCell.heightY + primaryCell.thickness * 0.32,
        primaryCell.cz + CLOUD_WIND_VZ * t0
      );
      const d0 = sampleCloudDensity(p0, t0, climate);
      expect(d0, `${id} Stratum-0 core density`).toBeGreaterThan(0.15);

      for (const dt of [5, 25, 137.5]) {
        const advected = vec3(
          p0.x + CLOUD_WIND_VX * dt,
          p0.y,
          p0.z + CLOUD_WIND_VZ * dt
        );
        const dAdvected = sampleCloudDensity(advected, t0 + dt, climate);
        expect(dAdvected, `${id} Lagrangian sync dt=${dt}s`).toBeCloseTo(d0, 6);
      }
    }
  });

  it('4. BladeElementAero preserves full-wing ridge lift with active wake segments and degrades physically under icing', () => {
    const aero = new BladeElementAero();
    const pos = vec3(-320, 335, -120);
    const cruiseVel = vec3(0, 0, -76);
    const ridgeFlow: FlowSample = {
      velocity: vec3(0, 18.0, 0), // Strong +18 m/s orographic ridge updraft!
      density: 1.225,
      turbulence: 0,
      shearProximity: 0,
      shearDeltaU: 0,
      thermalUpdraft: 0,
      wakeUpwash: 0,
      wakeCoreHazard: 0,
      wakeOwnerId: null,
      terrainAgl: 140,
      venturiBoost: 0,
      ridgeLift: 18.0,
    };

    // 4A. Full-wing ridge lift preservation before & after wake segments are emitted
    const cleanField = new FlowField();
    cleanField.reset([], [], false);
    const { craft: craftNoWake } = createTestSolDrifter(pos, cruiseVel);
    const wrenchNoWake = aero.computeWrench(craftNoWake, cleanField, ridgeFlow, FIXED_DT, 1.0);

    const wakeField = new FlowField();
    wakeField.reset([], [], false);
    // Emit far-field wake segments so strip sampleWake queries execute without changing local wing flow
    wakeField.emitVortexSegment('rival_far', vec3(1400, 335, 1200), vec3(1400, 335, 1260), 95, 2.0, 20);
    const { craft: craftWithWake } = createTestSolDrifter(pos, cruiseVel);
    const wrenchWithWake = aero.computeWrench(craftWithWake, wakeField, ridgeFlow, FIXED_DT, 1.0);

    expect(wrenchNoWake.liftTotal).toBeGreaterThan(50_000);
    expect(wrenchWithWake.liftTotal).toBeCloseTo(wrenchNoWake.liftTotal, 0);

    // 4B. Physical wing icing degradation (icingFactor = 0.85 reduces peak lift & stall margin vs clean wing)
    const highAlphaVel = vec3(0, -19.5, -76); // alpha ≈ 14.4° (between iced 11.7° and clean 15.2° stall!)
    const stillAir: FlowSample = {
      ...ridgeFlow,
      velocity: vec3(0, 0, 0),
      ridgeLift: 0,
    };

    const { craft: cleanCraft } = createTestSolDrifter(pos, highAlphaVel);
    cleanCraft._icingFactor = 0.0;
    cleanCraft.aero.icingFactor = 0.0;

    const { craft: icedCraft } = createTestSolDrifter(pos, highAlphaVel);
    icedCraft._icingFactor = 0.85;
    icedCraft.aero.icingFactor = 0.85;

    let cleanWrench = aero.computeWrench(cleanCraft, cleanField, stillAir, FIXED_DT, 0);
    let icedWrench = aero.computeWrench(icedCraft, cleanField, stillAir, FIXED_DT, 0);
    for (let step = 1; step <= 40; step++) {
      const t = step * FIXED_DT;
      cleanWrench = aero.computeWrench(cleanCraft, cleanField, stillAir, FIXED_DT, t);
      icedWrench = aero.computeWrench(icedCraft, cleanField, stillAir, FIXED_DT, t);
    }

    expect(icedWrench.separationX).toBeLessThan(cleanWrench.separationX - 0.05);
    expect(icedWrench.stallMargin).toBeLessThan(cleanWrench.stallMargin - 0.03);
    expect(icedWrench.liftTotal).toBeLessThan(cleanWrench.liftTotal * 0.85);
  });

  it('5. Static GLSL ES reserved-word audit finds 0 forbidden identifiers across all src/**/*.ts shaders', () => {
    const srcRoot = path.resolve(__dirname, '../src');
    const tsFiles = collectTsFiles(srcRoot);
    const forbiddenRe = /\b(active|input|output|filter|sample|half|fixed)\b/g;
    const shaderExtractors = [
      /(?:vertexShader|fragmentShader)\s*:\s*(?:\/\*[\s\S]*?\*\/\s*)?`([\s\S]*?)`/g,
      /(?:export\s+)?const\s+[A-Z0-9_]*(?:GLSL|VERT|FRAG|SHADER)[A-Z0-9_]*\s*=\s*(?:\/\*[\s\S]*?\*\/\s*)?`([\s\S]*?)`/g,
    ];

    let totalShaderBlocks = 0;
    const violations: string[] = [];

    for (const filePath of tsFiles) {
      const source = fs.readFileSync(filePath, 'utf8');
      const seenRanges = new Set<number>();

      for (const extractor of shaderExtractors) {
        extractor.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = extractor.exec(source)) !== null) {
          const blockStart = match.index;
          if (seenRanges.has(blockStart)) continue;
          seenRanges.add(blockStart);
          totalShaderBlocks++;

          // Strip JS template interpolations (${...}) and GLSL comments (// and /* */)
          const glslOnly = match[1]
            .replace(/\$\{[\s\S]*?\}/g, ' ')
            .replace(/\/\*[\s\S]*?\*\//g, ' ')
            .replace(/\/\/[^\n]*/g, ' ');

          forbiddenRe.lastIndex = 0;
          let hit: RegExpExecArray | null;
          while ((hit = forbiddenRe.exec(glslOnly)) !== null) {
            const relFile = path.relative(srcRoot, filePath);
            violations.push(`${relFile}: forbidden GLSL ES identifier "${hit[1]}"`);
          }
        }
      }
    }

    expect(totalShaderBlocks).toBeGreaterThanOrEqual(30);
    expect(violations).toEqual([]);
  });

  it('6. DiscoSynthAudio defaults to Pure Flight Acoustics (musicEnabled=false) and routes headset alerts dry bypassing cabinConvolver', () => {
    const audioDefault = new DiscoSynthAudio();
    expect(audioDefault.isMusicEnabled()).toBe(false);

    // Lightweight mock AudioContext graph recorder to verify physical bus separation
    interface MockNode {
      kind: string;
      id: number;
      connections: MockNode[];
      connect(dest: MockNode): MockNode;
      disconnect(): void;
      onended: (() => void) | null;
      [key: string]: unknown;
    }

    let nextId = 1;
    const allNodes: MockNode[] = [];

    const makeParam = (initial = 0) => ({
      value: initial,
      setValueAtTime: () => {},
      setTargetAtTime: () => {},
      linearRampToValueAtTime: () => {},
      exponentialRampToValueAtTime: () => {},
      cancelScheduledValues: () => {},
    });

    const makeNode = (kind: string, extra: Record<string, unknown> = {}): MockNode => {
      const node: MockNode = {
        kind,
        id: nextId++,
        connections: [],
        onended: null,
        connect(dest: MockNode) {
          this.connections.push(dest);
          return dest;
        },
        disconnect() {},
        ...extra,
      };
      allNodes.push(node);
      return node;
    };

    class MockAudioContext {
      public state: AudioContextState = 'running';
      public sampleRate = 48000;
      public currentTime = 10.0;
      public destination = makeNode('destination');
      public resume() {
        return Promise.resolve();
      }
      public createGain() {
        return makeNode('gain', { gain: makeParam(1) });
      }
      public createDynamicsCompressor() {
        return makeNode('compressor', {
          threshold: makeParam(-14),
          knee: makeParam(18),
          ratio: makeParam(4),
          attack: makeParam(0.004),
          release: makeParam(0.18),
        });
      }
      public createConvolver() {
        return makeNode('convolver', { buffer: null });
      }
      public createBiquadFilter() {
        return makeNode('biquad', {
          type: 'lowpass',
          frequency: makeParam(800),
          Q: makeParam(1),
          gain: makeParam(0),
        });
      }
      public createStereoPanner() {
        return makeNode('panner', { pan: makeParam(0) });
      }
      public createOscillator() {
        return makeNode('oscillator', {
          type: 'sine',
          frequency: makeParam(440),
          detune: makeParam(0),
          start: () => {},
          stop: () => {},
        });
      }
      public createBuffer(channels: number, length: number, sampleRate: number) {
        const chData = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          numberOfChannels: channels,
          length,
          sampleRate,
          duration: length / sampleRate,
          getChannelData: (c: number) => chData[c],
        };
      }
      public createBufferSource() {
        return makeNode('bufferSource', {
          buffer: null,
          loop: false,
          loopStart: 0,
          loopEnd: 0,
          playbackRate: makeParam(1),
          start: () => {},
          stop: () => {},
        });
      }
    }

    const canReach = (start: MockNode, target: MockNode): boolean => {
      const visited = new Set<MockNode>();
      const queue: MockNode[] = [start];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (cur === target) return true;
        if (visited.has(cur)) continue;
        visited.add(cur);
        for (const next of cur.connections) {
          queue.push(next);
        }
      }
      return false;
    };

    const g = globalThis as unknown as {
      window?: Record<string, unknown>;
      AudioContext?: unknown;
    };
    const prevWindow = g.window;
    const prevAudioCtx = g.AudioContext;
    g.AudioContext = MockAudioContext;
    g.window = { ...(prevWindow ?? {}), AudioContext: MockAudioContext };

    try {
      const audio = new DiscoSynthAudio();
      expect(audio.isMusicEnabled()).toBe(false);
      audio.unlock();

      const internal = audio as unknown as {
        ctx: MockAudioContext;
        masterGain: MockNode;
        cabinBus: MockNode;
        headsetBus: MockNode;
      };
      const convolver = allNodes.find((n) => n.kind === 'convolver');
      expect(convolver, 'cabinConvolver created').toBeDefined();
      expect(internal.cabinBus).toBeDefined();
      expect(internal.headsetBus).toBeDefined();

      // Cabin bus feeds the 135ms pressurized cockpit convolver; headset bus bypasses it 100% DRY!
      expect(canReach(internal.cabinBus, convolver!)).toBe(true);
      expect(canReach(internal.headsetBus, internal.masterGain)).toBe(true);
      expect(canReach(internal.headsetBus, convolver!)).toBe(false);

      const baseSignals: SimSignals = {
        simTime: 10.5,
        bpm: 120,
        beatPhase: 0.25,
        barIndex: 2,
        isDownbeatWindow: false,
        playerAirspeed: 44,
        playerAlpha: 0.34,
        playerCl: 0.65,
        playerSeparationX: 0.18,
        playerStallMargin: -0.05,
        playerBuffet: 0.85,
        playerEnergyRate: -6,
        playerFlowScore: 0.22,
        playerInWake: 0,
        playerSoarPulse: 0,
        playerResonanceLocking: false,
        playerFullFlow: false,
        playerStalled: true,
        recentDiscFire: false,
        recentDiscOverdrive: false,
        recentHitConfirm: false,
        recentSalute: false,
        playerTrimPitch: 0,
        playerSasActive: false,
        playerBeta: 0,
        playerGLoad: 1.0,
        tutorialStep: -1,
        tutorialFocus: null,
        recentDiscHitRing: false,
        hitBurstPos: null,
        playerAgl: 18,
        playerGroundEffect: 0,
        playerRidgeLift: 0,
        playerVenturiBoost: 0,
        playerLocalG: 1.0,
        playerGravityPull: 0,
        playerSlingshotPulse: 0,
        playerTerrainWarn: false,
        recentTerrainScrape: false,
        recentSlingshot: false,
        tempC: -4,
        humidity: 0.5,
        rainOnGlass: 0,
        mistOnGlass: 0,
        seaSprayOnGlass: 0,
        frostOnGlass: 0,
        dustOnGlass: 0,
        icingFactor: 0.0,
        inCloudFactor: 0,
        overWater: false,
        waterfallProximity: 0,
        waterfallPan: 0,
        recentWaterSplash: false,
        climateId: 'alpine_mountains',
      };

      // Prime initial stall edge so sustained-stall reed horn fires without the one-shot cabin stall-entry rumble
      audio.update(baseSignals);
      internal.ctx.currentTime = 11.2;

      // Trigger all 4 headset alerts: VHF squelch, sustained stall reed horn, GPWS pull-up whoop, Master Caution chime
      const countBeforeAlerts = allNodes.length;
      audio.triggerHeadsetRadioSquelch(false);
      audio.update({
        ...baseSignals,
        simTime: 11.2,
        playerTerrainWarn: true,
        icingFactor: 0.4,
      });

      const alertNodes = allNodes.slice(countBeforeAlerts);
      expect(alertNodes.length).toBeGreaterThan(0);

      // Every headset alert source node created (VHF squelch, GPWS whoop, stall horn, Master Caution)
      // must route strictly to headsetBus and NEVER to cabinConvolver!
      const alertSources = alertNodes.filter(
        (n) => n.kind === 'oscillator' || n.kind === 'bufferSource'
      );
      expect(alertSources.length).toBeGreaterThanOrEqual(4);
      for (const src of alertSources) {
        expect(canReach(src, internal.headsetBus), `alert ${src.kind}#${src.id} -> headsetBus`).toBe(
          true
        );
        expect(canReach(src, convolver!), `alert ${src.kind}#${src.id} bypasses cabinConvolver`).toBe(
          false
        );
      }

      // Contrast: cabin mechanical hydraulic flap actuation routes into cabinBus -> cabinConvolver!
      const countBeforeCabin = allNodes.length;
      audio.triggerFlapAirbrakeActuation(10.8, true, 78);
      const cabinSources = allNodes
        .slice(countBeforeCabin)
        .filter((n) => n.kind === 'oscillator' || n.kind === 'bufferSource');
      expect(cabinSources.length).toBeGreaterThan(0);
      for (const src of cabinSources) {
        expect(canReach(src, internal.cabinBus), `cabin ${src.kind}#${src.id} -> cabinBus`).toBe(
          true
        );
        expect(canReach(src, convolver!), `cabin ${src.kind}#${src.id} -> cabinConvolver`).toBe(
          true
        );
      }
    } finally {
      g.AudioContext = prevAudioCtx;
      g.window = prevWindow;
    }
  });
});

describe('LAMINAR // 79 — Round 8 Hyper-Realism & Interactive Cockpit Proof Suite', () => {
  it('7. Aurelia-79 jagged Matterhorn sharpness (<5% flat-top highland) and grounded unobstructed observatory spurs', () => {
    const encounter = ENCOUNTERS.find((e) => e.terrainConfig.biome === 'aurelia_mesa');
    expect(encounter, 'Aurelia-79 encounter present').toBeDefined();

    const terrain = new TerrainField(encounter!.terrainConfig);
    const spawn = encounter!.playerSpawnPos;
    const waterY = terrain.config.waterLevel ?? 18;
    const landmarks = terrain.placeLandmarksForBiome();

    // 7A. Verify jagged alpine Matterhorn peaks replaced flat dam slabs across the highland cirque
    let highlandCount = 0;
    let flatTopCount = 0;
    let maxPeakY = -Infinity;

    for (let x = -1100; x <= 1100; x += 35) {
      for (let z = -1200; z <= 400; z += 35) {
        const h = terrain.heightAt(x, z);
        if (h > maxPeakY) maxPeakY = h;
        if (h > 150) {
          highlandCount++;
          const n = terrain.normalAt(x, z);
          if (n.y > 0.995) {
            flatTopCount++;
          }
        }
      }
    }

    expect(highlandCount, 'Aurelia-79 highland sample count (h > 150m)').toBeGreaterThan(200);
    expect(maxPeakY, 'Aurelia-79 alpine peaks rise sharply above 280m').toBeGreaterThan(280);
    const flatTopFraction = flatTopCount / highlandCount;
    expect(
      flatTopFraction,
      `Aurelia-79 highland flat-top fraction (${(flatTopFraction * 100).toFixed(2)}%) must be < 5%`
    ).toBeLessThan(0.05);

    // 7B. Verify both aurelia_observatory_1 & aurelia_observatory_2 have 0m LOS occlusion & grounded sloped spurs
    const obsIds = ['aurelia_observatory_1', 'aurelia_observatory_2'] as const;
    for (const obsId of obsIds) {
      const obs = landmarks.find((lm) => lm.id === obsId);
      expect(obs, `${obsId} present`).toBeDefined();

      const midTarget = vec3(obs!.pos.x, obs!.pos.y + obs!.height * 0.5, obs!.pos.z);
      const topTarget = vec3(obs!.pos.x, obs!.pos.y + obs!.height, obs!.pos.z);
      const midLos = hasUnobstructedRay(terrain, spawn, midTarget, 64, 0.01);
      const topLos = hasUnobstructedRay(terrain, spawn, topTarget, 64, 0.01);

      expect(midLos.maxOcclusion, `${obsId} bMid LOS occlusion from spawn`).toBe(0);
      expect(topLos.maxOcclusion, `${obsId} bTop LOS occlusion from spawn`).toBe(0);

      // Solid granite bedrock crown directly beneath foundation footprint (zero floating overhang)
      const summitY = terrain.heightAt(obs!.pos.x, obs!.pos.z);
      expect(summitY, `${obsId} summit pad elevation`).toBeGreaterThan(170);
      for (const [ox, oz] of [
        [20, 0],
        [-20, 0],
        [0, 20],
        [0, -20],
      ]) {
        const padH = terrain.heightAt(obs!.pos.x + ox, obs!.pos.z + oz);
        expect(
          Math.abs(padH - summitY),
          `${obsId} solid foundation crown at (${ox}, ${oz})`
        ).toBeLessThanOrEqual(4.0);
      }

      // Continuous sloped granite spur descending down toward the alpine tarn lake shore
      const riverX = terrain.riverCenterX(obs!.pos.z);
      const towardLakeX = Math.sign(riverX - obs!.pos.x);
      expect(Math.abs(towardLakeX), `${obsId} lateral offset from lake center`).toBe(1);

      const sampleDists = [0, 20, 40, 60, 80, 100, 120, 140];
      const profile = sampleDists.map((d) =>
        terrain.heightAt(obs!.pos.x + towardLakeX * d, obs!.pos.z)
      );

      // Profile starts at observatory summit, stays grounded on mid-slope, and descends to lake shore
      expect(profile[0], `${obsId} spur summit`).toBeCloseTo(summitY, 1);
      expect(profile[3], `${obsId} spur mid-shoulder (60m) grounded above water`).toBeGreaterThan(
        waterY + 40
      );
      expect(profile[3], `${obsId} spur mid-shoulder (60m) sloping below summit`).toBeLessThan(
        summitY - 8
      );
      expect(
        Math.min(profile[6], profile[7]),
        `${obsId} spur toe reaches lake shore/bed by 120..140m`
      ).toBeLessThanOrEqual(waterY + 2.0);

      // Verify smooth, continuous downward slope (no detached sheer vertical cliff drop or rising wall between steps)
      for (let i = 1; i < profile.length; i++) {
        const delta = profile[i] - profile[i - 1];
        expect(
          delta,
          `${obsId} spur step ${sampleDists[i - 1]}m->${sampleDists[i]}m does not spike upward`
        ).toBeLessThanOrEqual(6.0);
        expect(
          delta,
          `${obsId} spur step ${sampleDists[i - 1]}m->${sampleDists[i]}m descends smoothly (no shear chasm)`
        ).toBeGreaterThanOrEqual(-85.0);
      }
    }
  });

  it('8. Pelagia-54 open sapphire ocean horizon (spawn az +20°..+80° maxRise < 15m) and submerged lagoon landmarks', () => {
    const encounter = ENCOUNTERS.find((e) => e.terrainConfig.biome === 'saturnia_spires');
    expect(encounter, 'Pelagia-54 encounter present').toBeDefined();

    const terrain = new TerrainField(encounter!.terrainConfig);
    const spawn = encounter!.playerSpawnPos;
    const waterY = terrain.config.waterLevel ?? 42;
    const landmarks = terrain.placeLandmarksForBiome();

    // 8A. Sweep eastern/northeastern sea-facing arc (spawn az +20°..+80°) out to 1800m
    let globalMaxRise = -Infinity;
    let farOpenOceanSamples = 0;
    let farTotalSamples = 0;

    for (let azDeg = 20; azDeg <= 80; azDeg += 5) {
      const azRad = (azDeg * Math.PI) / 180;
      const dirX = Math.sin(azRad);
      const dirZ = -Math.cos(azRad);
      let rayMaxRise = -Infinity;

      for (let dist = 100; dist <= 1800; dist += 20) {
        const px = spawn.x + dirX * dist;
        const pz = spawn.z + dirZ * dist;
        const rise = terrain.heightAt(px, pz) - waterY;
        if (rise > rayMaxRise) rayMaxRise = rise;
        if (rise > globalMaxRise) globalMaxRise = rise;

        if (dist >= 1200) {
          farTotalSamples++;
          if (rise < -10) {
            farOpenOceanSamples++;
          }
        }
      }

      expect(
        rayMaxRise,
        `Pelagia-54 spawn az +${azDeg}° maxRise (${rayMaxRise.toFixed(2)}m above waterY) must be < 15m`
      ).toBeLessThan(15.0);
    }

    expect(globalMaxRise, 'Pelagia-54 E/NE arc max elevation above sea level').toBeLessThan(15.0);
    expect(
      farOpenOceanSamples,
      'Pelagia-54 E/NE horizon beyond 1200m opens into boundless deep sapphire sea'
    ).toBe(farTotalSamples);

    // 8B. Verify pelagia_sea_arch_1, pelagia_sea_arch_2 & pelagia_ocean_rig_1 sit over submerged lagoon seabed (< waterY - 2m)
    const marineLandmarkIds = [
      'pelagia_sea_arch_1',
      'pelagia_sea_arch_2',
      'pelagia_ocean_rig_1',
    ] as const;

    for (const lmId of marineLandmarkIds) {
      const lm = landmarks.find((item) => item.id === lmId);
      expect(lm, `${lmId} present`).toBeDefined();

      const centerBed = terrain.heightAt(lm!.pos.x, lm!.pos.z);
      expect(centerBed, `${lmId} center seabed`).toBeLessThan(waterY - 2.0);

      for (const [ox, oz] of [
        [-20, 0],
        [20, 0],
        [0, -20],
        [0, 20],
        [-16, -16],
        [16, 16],
      ]) {
        const bed = terrain.heightAt(lm!.pos.x + ox, lm!.pos.z + oz);
        expect(bed, `${lmId} seabed at (${ox}, ${oz})`).toBeLessThan(waterY - 2.0);
      }
    }
  });

  it('9. 3-Mode Tactical CRT MFD cycles aero -> nav -> orbit -> aero and accepts live tactical context', () => {
    try {
      // Initial default global CRT mode must be 'aero'
      expect(getGlobalCrtMode()).toBe('aero');

      // Exact cyclic progression: 'aero' -> 'nav' -> 'orbit' -> 'aero'
      expect(cycleGlobalCrtMode()).toBe('nav');
      expect(getGlobalCrtMode()).toBe('nav');

      expect(cycleGlobalCrtMode()).toBe('orbit');
      expect(getGlobalCrtMode()).toBe('orbit');

      expect(cycleGlobalCrtMode()).toBe('aero');
      expect(getGlobalCrtMode()).toBe('aero');

      // Build live tactical context directly from Pelagia-54 encounter (landmarks, thermals, rivals, orbitingBodies)
      const encounter = ENCOUNTERS.find((e) => e.terrainConfig.biome === 'saturnia_spires')!;
      const sim = new FluidSimEngine(54);
      sim.initWorld({
        encounterId: encounter.id,
        title: encounter.title,
        subtitle: encounter.subtitle,
        bpm: encounter.bpm,
        terrainConfig: encounter.terrainConfig,
        climateConfig: encounter.climateConfig,
        planetarySystem: encounter.planetarySystem,
        shearLayers: encounter.shearLayers,
        thermals: encounter.thermals,
        spawns: [
          {
            id: 'player',
            name: 'Velvet-Saucer',
            isPlayer: true,
            tier: encounter.recommendedTier,
            upgrades: TEST_UPGRADES,
            pos: encounter.playerSpawnPos,
            vel: encounter.playerSpawnVel,
          },
          ...encounter.rivals.map((r) => ({
            id: r.id,
            name: r.name,
            isPlayer: false,
            tier: r.tier,
            upgrades: TEST_UPGRADES,
            pos: r.spawnPos,
            vel: r.spawnVel,
            harmony: r.harmony,
          })),
        ],
      });

      const liveContext: CrtTacticalContext = {
        landmarks: sim.landmarks,
        thermals: sim.flowField.thermals,
        rings: sim.encounter.calibrationRings,
        rivals: sim.aircraft.filter((c) => !c.isPlayer),
        orbitingBodies: sim.gravity.bodies,
        windVec: vec3(8.5, 0, -4.2),
        surfaceGravity: encounter.planetarySystem.surfaceGravity,
        planetName: encounter.planetarySystem.planetName,
        biteTestRemaining: 1.6,
        cruiseThrottleActive: true,
        flapLatchActive: false,
      };

      expect(liveContext.landmarks.length).toBeGreaterThan(0);
      expect(liveContext.thermals.length).toBeGreaterThan(0);
      expect(liveContext.rivals.length).toBeGreaterThan(0);
      expect(liveContext.orbitingBodies.length).toBeGreaterThan(0);

      expect(() => setGlobalCrtTacticalContext(liveContext)).not.toThrow();

      // Mode switching remains clean with live tactical context populated
      expect(setGlobalCrtMode('nav')).toBe('nav');
      expect(getGlobalCrtMode()).toBe('nav');
      expect(cycleGlobalCrtMode()).toBe('orbit');
      expect(cycleGlobalCrtMode()).toBe('aero');

      // Clearing tactical context cleanly
      expect(() => setGlobalCrtTacticalContext(null)).not.toThrow();
    } finally {
      setGlobalCrtMode('aero');
      setGlobalCrtTacticalContext(null);
    }
  });
});
