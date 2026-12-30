import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { bodyAxes } from '../src/sim/math';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';
import type { CraftTierId } from '../src/sim/types';

function initSim(encounterId = 'calibration', tier: CraftTierId = 'chronos_dart'): FluidSimEngine {
  const enc = ENCOUNTERS.find((e) => e.id === encounterId);
  if (!enc) throw new Error(`Encounter not found: ${encounterId}`);
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    encounterId: enc.id,
    title: enc.title,
    subtitle: enc.subtitle,
    bpm: enc.bpm,
    shearLayers: enc.shearLayers,
    thermals: enc.thermals,
    terrainConfig: enc.terrainConfig,
    climateConfig: enc.climateConfig,
    planetarySystem: enc.planetarySystem,
    spawns: [
      {
        id: 'player',
        name: 'PLAYER',
        isPlayer: true,
        tier,
        upgrades: {
          governorStripped: false,
          counterRotatingRotor: false,
          harmonicCapacitor: false,
          vortexSculptor: false,
        },
        pos: { x: 0, y: 120, z: 0 },
        vel: { x: 0, y: 0, z: -48 },
      },
    ],
  });
  return sim;
}

describe('Round 13 polish & regressions', () => {
  const mainSource = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
  const envSource = readFileSync(resolve(process.cwd(), 'src/render/environmentBuilders.ts'), 'utf8');

  it('[P2][D10] removes obsolete ParkourSupportSim cast and calls findSupportingParkourPieceAt directly', () => {
    expect(mainSource).not.toContain('ParkourSupportSim');
    expect(mainSource).toContain('const hit = this.sim.findSupportingParkourPieceAt(x, yHint, z, maxAboveM);');
  });

  it('[P2][D9] aligns direct hotBoardAircraft() fallback yaw with horizontal velocity when strafing or carving', () => {
    // 1. Strafing on-foot (+X while facing North / yaw = 0)
    {
      const sim = initSim('calibration', 'sol_drifter');
      const groundY = sim.terrain.heightAt(40, -40);
      sim.deployOnFoot({ pos: { x: 40, y: groundY, z: -40 }, vel: { x: 0, y: 0, z: 0 }, yaw: 0 });
      sim.setOnFootInput({ forward: false, back: false, left: false, right: true, sprint: false });
      const raw = createEmptyRawKeys();
      for (let i = 0; i < 20; i++) {
        sim.step({ player: raw }, FIXED_DT);
      }
      const ofs = sim.getOnFootState();
      const hSpd = Math.hypot(ofs.vel.x, ofs.vel.z);
      expect(hSpd).toBeGreaterThan(0.5);
      const strafeVx = ofs.vel.x;
      const strafeVz = ofs.vel.z;
      const yawBefore = ofs.yaw;
      expect(Math.abs(Math.sin(yawBefore) * strafeVx + Math.cos(yawBefore) * strafeVz) / hSpd).toBeLessThan(0.2);

      sim.hotBoardAircraft();
      const player = sim.getPlayer()!;
      const axes = bodyAxes(player.quat);
      const outHSpd = Math.hypot(player.vel.x, player.vel.z);
      const dot = (axes.forward.x * player.vel.x + axes.forward.z * player.vel.z) / outHSpd;
      expect(dot).toBeGreaterThan(0.99);
    }

    // 2. Carving hoverboard (lateral slip angle between board yaw and velocity vector)
    {
      const sim = initSim('calibration', 'chronos_dart');
      const groundY = sim.terrain.heightAt(0, -120);
      sim.deploySpeeder('hoverboard', { x: 0, y: groundY + 1.2, z: -120 }, 0, {
        vel: { x: 0, y: 0, z: -24 },
        fromMode: 'aircraft',
        preserveFlow: true,
      });
      const ctrl = createEmptySpeederControl();
      ctrl.forward = true;
      ctrl.right = true;
      ctrl.boost = true;
      for (let i = 0; i < 18; i++) {
        sim.stepSpeeder(ctrl, FIXED_DT);
      }
      const hb = sim.getHoverboardState();
      // Ensure a measurable carving slip angle relative to board nose heading
      const slipVx = 16;
      const slipVz = -10;
      hb.yaw = 0;
      hb.vel.x = slipVx;
      hb.vel.z = slipVz;
      const hSpd = Math.hypot(hb.vel.x, hb.vel.z);
      expect(hSpd).toBeGreaterThan(0.5);

      sim.hotBoardAircraft();
      const player = sim.getPlayer()!;
      const axes = bodyAxes(player.quat);
      const outHSpd = Math.hypot(player.vel.x, player.vel.z);
      const dot = (axes.forward.x * player.vel.x + axes.forward.z * player.vel.z) / outHSpd;
      expect(dot).toBeGreaterThan(0.99);
    }

    // 3. Stationary fallback (hSpd <= 0.5) preserves existing srcYaw
    {
      const sim = initSim('calibration', 'stardust');
      const facingYaw = 1.15;
      const groundY = sim.terrain.heightAt(20, -20);
      sim.deployOnFoot({ pos: { x: 20, y: groundY, z: -20 }, yaw: facingYaw });
      sim.hotBoardAircraft({ vel: { x: 0.25, y: 0, z: -0.25 } }); // hSpd ~= 0.354 <= 0.5
      const player = sim.getPlayer()!;
      const axes = bodyAxes(player.quat);
      const expectedFx = -Math.sin(facingYaw);
      const expectedFz = -Math.cos(facingYaw);
      expect(axes.forward.x * expectedFx + axes.forward.z * expectedFz).toBeGreaterThan(0.9999);
    }

    // 4. Explicit override.yaw still wins even when horizontal velocity exceeds 0.5 m/s
    {
      const sim = initSim('calibration', 'velvet_saucer');
      const explicitYaw = Math.PI * 0.7;
      const groundY = sim.terrain.heightAt(20, -20);
      sim.deployOnFoot({ pos: { x: 20, y: groundY, z: -20 }, yaw: 0 });
      sim.hotBoardAircraft({ vel: { x: 18, y: 0, z: 0 }, yaw: explicitYaw });
      const player = sim.getPlayer()!;
      const axes = bodyAxes(player.quat);
      const expectedFx = -Math.sin(explicitYaw);
      const expectedFz = -Math.cos(explicitYaw);
      expect(axes.forward.x * expectedFx + axes.forward.z * expectedFz).toBeGreaterThan(0.9999);
    }
  });

  it('[R13][D4+D8] enforces environment shader fixes in environmentBuilders.ts', () => {
    // Vulcan sulfurMask uses domain-warped fbm2Fast (sulfurNoise/sulfurDetail), NOT triFineCrag
    const sulfurMatch = envSource.match(/float\s+sulfurMask\s*=\s*[\s\S]*?;/);
    expect(sulfurMatch).not.toBeNull();
    const sulfurExpr = sulfurMatch![0];
    expect(sulfurExpr).toContain('sulfurNoise');
    expect(sulfurExpr).toContain('sulfurDetail');
    expect(sulfurExpr).not.toContain('triFineCrag');

    // Stratum-0 & Stratum-1 clouds both use topDownView = smoothstep(0.02, 0.28, V.y) (sharpened from 0.06..0.42 in R14)
    const topDownMatches =
      envSource.match(/float\s+topDownView\s*=\s*smoothstep\(0\.02,\s*0\.28,\s*V\.y\);/g) ?? [];
    expect(topDownMatches.length).toBe(2);
    expect(envSource).not.toContain('smoothstep(0.45, 0.90, V.y)');

    // Borealis sastrugiGrad zeroes out on steep cliffs & ice walls
    const sastrugiMatch = envSource.match(/sastrugiGrad\s*=\s*vec2\(sX\s*-\s*sC[\s\S]*?;/);
    expect(sastrugiMatch).not.toBeNull();
    expect(sastrugiMatch![0]).toMatch(
      /\(1\.0\s*-\s*smoothstep\(0\.12,\s*0\.30,\s*cliffSteep\)\)\s*\*\s*\(1\.0\s*-\s*icebergMask\)/
    );
  });
});
