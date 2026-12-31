import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { createSpeederScene, type SpeederSceneCameraOut } from '../src/render/speederScene';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { createEmptyBoardingState } from '../src/sim/vehicleMode';
import { createHoverboardState } from '../src/speeders/hoverboardDynamics';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';

it('steps across a loaded board and passes the boom without snapping the camera or losing the grip', () => {
  const enc = ENCOUNTERS.find(e => e.id === 'twin_mirrors')!;
  const terrain = new RegionTerrain(enc.terrainConfig);
  const scene = createSpeederScene();
  try {
    scene.syncWorld(enc.terrainConfig.biome, terrain, enc.climateConfig, []);
    const pos = { x: 0, y: terrain.heightAt(0, 0) + 1, z: 0 };
    const ws = createWindsurfState({ ...pos }, 0);
    ws.active = ws.foiling = ws.isOverWater = true;
    ws.apparentWindSpeed = 24;
    ws.vel.z = -25;
    ws.foilHeightM = .72;
    ws.foilDeploy = 1;
    const camera: SpeederSceneCameraOut = {
      active: false, pos: { ...pos }, lookAt: { ...pos }, fovDeg: 94,
    };
    const params = {
      mode: 'windsurf' as const, transition: createEmptyBoardingState(),
      hoverboard: createHoverboardState({ ...pos }, 0), windsurf: ws,
      hoverDeployAlpha: 0, windsurfRigRaiseAlpha: 1,
      biome: enc.terrainConfig.biome, terrain, climate: enc.climateConfig, docks: [],
      tierAccentHex: 0x38bdf8, cameraMode: 'chase' as const,
      firstPerson: true, eyePitchRad: -.12, dt: 1/60, simTime: 1,
    };
    const boom = scene.root.getObjectByName('windsurf-boom-anchor')!;
    const handL = scene.root.getObjectByName('pilot3d_hand_l')!;
    const handR = scene.root.getObjectByName('pilot3d_hand_r')!;
    const eye = new Vector3(), prev = new Vector3(), left = new Vector3(), right = new Vector3();
    let farthest = 0, minGap = Infinity, maxSlip = 0;
    function hold(angle: number, ticks: number) {
      ws.sailAngleRad = angle;
      for (let i = 0; i < ticks; i++) {
        params.simTime += params.dt;
        scene.update(params, camera);
        scene.root.updateMatrixWorld(true);
        scene.getFirstPersonEyeWorldPos(eye, params.eyePitchRad);
        if (params.simTime > 1.02) farthest = Math.max(farthest, eye.distanceTo(prev));
        prev.copy(eye);
        boom.worldToLocal(handL.getWorldPosition(left));
        boom.worldToLocal(handR.getWorldPosition(right));
        minGap = Math.min(minGap, left.distanceTo(right));
        // The two wrists move to opposite sides of the clamp before
        // trading fore and aft positions. Their centre stays on the boom.
        maxSlip = Math.max(maxSlip, left.add(right).length() * .5);
      }
      return eye.x;
    }
    const port = hold(.65, 50);
    const starboard = hold(-.65, 55);
    expect(starboard - port).toBeGreaterThan(.35);
    hold(.65, 14);
    expect(hold(-.65, 48)).toBeCloseTo(starboard, 1);
    expect(hold(.65, 54)).toBeCloseTo(port, 1);
    expect(farthest).toBeLessThan(.09);
    expect(minGap).toBeGreaterThan(.13);
    expect(maxSlip).toBeLessThan(.025);

    // Check the same grip at both approaches to a wall with the deck
    // loaded either way. Sample the outside face and the narrow passage.
    const mast = scene.root.getObjectByName('windsurf-mast-group')!;
    const head = scene.root.getObjectByName('pilot3d_head')!;
    const helmet = new Vector3();
    for (const x of [400.712, 398.438, 398]) {
      for (const heading of [-.72, .31, Math.PI - .31, Math.PI + .72]) {
        for (const heel of [-.55, .55]) {
          for (const tack of [-1, 1]) {
            Object.assign(ws.pos, { x, y: 50.87, z: -420 });
            ws.headingRad = heading;
            ws.pitchRad = tack * .21;
            ws.heelRad = heel;
            params.simTime += 1;
            hold(tack * .65, 4);
            head.localToWorld(helmet.set(0, .165, -.006));
            // Allow 0.15 m for the helmet and 0.285 m for the cloth.
            expect(Math.abs(mast.worldToLocal(helmet).x)).toBeGreaterThan(.435);
            for (const pitch of [.2, -.12, -1.2]) {
              scene.getFirstPersonEyeWorldPos(eye, pitch);
              const wall = x > 400 ? eye.x - 400 : 1.15 - Math.abs(eye.x - 398);
              expect(wall).toBeGreaterThan(.24);
              // At 16:9, 94° FOV, a corner of the 0.13 m near rectangle
              // is 0.314 m from the eye. Include the cloth envelope too.
              expect(Math.abs(mast.worldToLocal(eye).x)).toBeGreaterThan(.6);
            }
          }
        }
      }
    }
    expect(minGap).toBeGreaterThan(.13);
    expect(maxSlip).toBeLessThan(.025);

    // Change tack on the approach, just as the mast comes upright. At
    // low frame rates the clamp travels forward in only two updates.
    params.dt = 1 / 12;
    ws.apparentWindSpeed = 41;
    for (const side of [-1, 1]) {
      for (const tack of [-1, 1]) {
        const wall = side > 0 ? 400 : 396;
        Object.assign(ws.pos, { x: wall + side * 4.84, y: 50.87, z: -410 });
        Object.assign(ws.vel, { x: -side * 12, y: 0, z: -22 });
        ws.headingRad = Math.atan2(side * .54, 1);
        ws.pitchRad = tack * .21;
        ws.heelRad = tack * .50;
        params.simTime += 2;
        hold(tack * .75, 1);
        for (let i = 0; i < 2; i++) {
          ws.pos.x += params.dt * ws.vel.x;
          ws.pos.z += params.dt * ws.vel.z;
          hold(-tack * .75, 1);
        }
      }
    }
    expect(minGap).toBeGreaterThan(.13);
    expect(maxSlip).toBeLessThan(.025);
  } finally {
    scene.dispose();
  }
});
