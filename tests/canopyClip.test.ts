import { Matrix4, PerspectiveCamera, ShaderLib, Vector4 } from 'three';
import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { createDefaultDossier } from '../src/ai/dossier';
import { wingSpawn } from '../src/sim/chorus';
import { FluidSimEngine, type CraftSpawnConfig } from '../src/sim/engine';
import { CANOPY_CLEARANCE, clipAirframe, drivePlume } from '../src/render/canopyClip';

it.each([ShaderLib.basic.fragmentShader, ShaderLib.standard.fragmentShader, ShaderLib.physical.fragmentShader,
  'void main() { gl_FragColor = vec4(1.); }'])('clips hulls, lamps and plumes in camera space %#', source => {
  const shader = { fragmentShader: source };
  clipAirframe(shader);
  expect(shader.fragmentShader).toContain('if (gl_FragCoord.w > 1.0 / ' + CANOPY_CLEARANCE + ') discard;');
});

it('protects the entire instrument deck while keeping the far rim and all mirror geometry', () => {
  const camera = new PerspectiveCamera(86, 16 / 9, 0.08, 6500);
  const aft = new Matrix4().makeRotationY(Math.PI);
  for (const plane of [camera.projectionMatrix, camera.projectionMatrix.clone().multiply(aft)]) {
    const sign = plane === camera.projectionMatrix ? -1 : 1;
    const clipped = (distance: number) =>
      1 / new Vector4(0.2, -0.3, sign * distance, 1).applyMatrix4(plane).w > 1 / CANOPY_CLEARANCE;
    expect(clipped(0.08)).toBe(true);
    expect(clipped(0.82)).toBe(true);
    expect(clipped(2.5)).toBe(false);
    expect(clipped(6.32 - 3.1)).toBe(false);
  }
});

it('shows a powered nozzle, never a speed or drift bonus on the intercepted craft', () => {
  const sim = new FluidSimEngine(1979);
  const e = region('roche_slingshot');
  const spawn: CraftSpawnConfig = {
    id: 'pilot', name: 'P', isPlayer: true, tier: 'sol_drifter', upgrades: createDefaultDossier().upgrades,
    pos: e.playerSpawnPos, vel: e.playerSpawnVel, autoTrim: true,
  };
  sim.initWorld({ ...e, encounterId: e.id, expedition: true, spawns: [spawn, wingSpawn(spawn, 'roche_slingshot')] });
  const wing = sim.aircraft[1];
  wing.controls.throttle = 1;
  wing.aero.airspeed = 145;
  wing.pos.y = 1550;
  expect(drivePlume(wing)).toBe(0);
  wing.pos.y = 1000;
  expect(drivePlume(wing)).toBeGreaterThan(0);
  expect(drivePlume(wing)).toBeLessThan(1);
  wing.pos.y = 222;
  wing.controls.throttle = 0;
  expect(drivePlume(wing)).toBe(0);
  wing.controls.throttle = 0.45;
  expect(drivePlume(wing)).toBeCloseTo(0.45);
  wing.decohered = true;
  expect(drivePlume(wing)).toBe(0);
});
