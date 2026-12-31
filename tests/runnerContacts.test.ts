import { Group, Matrix4, ShaderLib, Vector3, type InstancedMesh, type MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { createPilot3DModel } from '../src/pilot/pilot3dModel';
import { PILOT_RIG_METRICS } from '../src/pilot/pilotIkRig';
import {
  createContactAOUniforms, setContactOccluderSlot, updateContactOccluders,
  type ContactOccluderEntry,
} from '../src/render/ambientOcclusion';
import { RunnerContacts, updateRunnerContacts } from '../src/render/runnerContacts';
import { buildParkourMeshes } from '../src/render/surface/parkourMeshes';
import { RegionTerrain } from '../src/sim/regionTerrain';
import { createEmptyOnFootState } from '../src/sim/vehicleMode';
import { buildShoreDocksGroup, getWorldLandingDocks } from '../src/surface/shoreDocks';

function slots() {
  const empty = (): ContactOccluderEntry => ({ x: 0, y: 0, z: 0, radius: 0, fade: 0 });
  return { leftBoot: empty(), rightBoot: empty(), secondaryBody: empty(),
    craftHull: { x: -5, y: 32, z: 1, radius: 3.8, fade: 1 } };
}

function mount() {
  const root = new Group();
  const add = (name: string, x: number, y: number, z: number) => {
    const part = new Group();
    part.name = 'pilot3d_' + name;
    part.position.set(x, y, z);
    root.add(part);
    return part;
  };
  const ankle = PILOT_RIG_METRICS.ankleHeight;
  const left = add('boot_l', -0.11, ankle, -0.32);
  const right = add('boot_r', 0.11, ankle, 0.29);
  const pelvis = add('pelvis', 0, 0.88, -0.01);
  const state = createEmptyOnFootState();
  state.grounded = true;
  return { root, left, right, pelvis, state, rig: new RunnerContacts(root), out: slots() };
}

describe('runner contact occlusion', () => {
  it('shares live boot and sunlight state across the dock, sloping ramp and painted pad', () => {
    const { terrainConfig, climateConfig } = region('velvet_shear');
    const docks = getWorldLandingDocks(terrainConfig.biome, new RegionTerrain(terrainConfig), climateConfig);
    const receivers = buildParkourMeshes([]);
    const disposables: Array<{ dispose(): void }> = [];
    try {
      const group = buildShoreDocksGroup(docks, climateConfig, disposables, receivers.uniforms);
      const paint = group.getObjectByName('shore_dock_pad_markings') as InstancedMesh;
      const pad = docks.find(d => d.kind === 'aircraft_pad')!;
      const marking = new Matrix4();
      paint.getMatrixAt(0, marking);
      expect(marking.elements[13]).toBeGreaterThan(pad.deckY);
      expect(marking.elements[13] - pad.deckY).toBeLessThan(0.005);
      expect((paint.material as MeshStandardMaterial).polygonOffset).toBe(true);
      for (const name of ['shore_dock_decks', 'shore_dock_ramps', 'shore_dock_pad_markings']) {
        const material = (group.getObjectByName(name) as InstancedMesh).material as MeshStandardMaterial;
        type Args = Parameters<typeof material.onBeforeCompile>;
        const shader = { ...ShaderLib.standard, uniforms: {} } as Args[0];
        material.onBeforeCompile(shader, {} as Args[1]);
        expect(shader.uniforms.uBootAxis).toBe(receivers.uniforms.uBootAxis);
        expect(shader.uniforms.uContactFade).toBe(receivers.uniforms.uContactFade);
        expect(shader.uniforms.uNearSunShadowMap).toBe(receivers.uniforms.uNearSunShadowMap);
        expect(shader.fragmentShader).toContain('aoEvalContactOccluders(surfacePoint, surfaceFacing)');
      }
    } finally {
      for (const d of disposables) d.dispose();
      receivers.dispose();
    }
  });

  it('follows both posed soles through a turn when neither stance target is locked', () => {
    const { root, left, right, state, rig, out } = mount();
    expect(state.footLockL + state.footLockR).toBe(0);
    root.position.set(18, 25, -380);
    root.rotation.y = 1.3;
    updateRunnerContacts(rig, state, out);
    for (const [limb, boot] of [[left, out.leftBoot], [right, out.rightBoot]] as const) {
      expect(boot.fade).toBe(1);
      const ball = new Vector3(0, -PILOT_RIG_METRICS.ankleHeight, -PILOT_RIG_METRICS.footBallFwd);
      limb.localToWorld(ball);
      const actual = new Vector3().copy(boot).add(boot.bootAxis!);
      expect(actual.x).toBeCloseTo(ball.x, 6);
      expect(actual.z).toBeCloseTo(ball.z, 6);
      expect(actual.y - ball.y).toBeGreaterThan(0);
      expect(actual.y - ball.y).toBeLessThan(boot.radius);
    }
    const leftAxis = out.leftBoot.bootAxis;
    const hull = { ...out.craftHull };
    left.position.y += 0.18;
    updateRunnerContacts(rig, state, out);
    expect(out.leftBoot.bootAxis).toBe(leftAxis);
    expect(out.leftBoot.fade).toBe(0);
    expect(out.rightBoot.fade).toBe(1);
    expect(out.craftHull).toEqual(hull);
  });

  it('keeps a sloping pair planted while crouching and releases the swing leg independently', () => {
    const { root, right, pelvis, state, rig, out } = mount();
    root.rotation.x = 0.37;
    const up = new Vector3(0, 1, 0).applyQuaternion(root.quaternion);
    state.lastSurfaceNormal = up;
    updateRunnerContacts(rig, state, out);
    expect(out.leftBoot.fade).toBe(1);
    expect(out.rightBoot.fade).toBe(1);
    expect(Math.abs(out.rightBoot.bootAxis!.y)).toBeGreaterThan(0.02);
    const before = out.secondaryBody.y;
    pelvis.position.y -= 0.35;
    right.position.y += 0.067;
    updateRunnerContacts(rig, state, out);
    expect(out.secondaryBody.y).toBeLessThan(before);
    expect(out.leftBoot.fade).toBe(1);
    expect(out.rightBoot.fade).toBeGreaterThan(0);
    expect(out.rightBoot.fade).toBeLessThan(1);
  });

  it('clears load on swim, launch, hidden pilot and mount changes without stale axes', () => {
    const { root, state, rig, out } = mount();
    const uniforms = createContactAOUniforms();
    const axes = uniforms.uBootAxis.value;
    function sample(visible = true) {
      updateRunnerContacts(visible ? rig : null, state, out);
      updateContactOccluders(uniforms, out);
      expect(uniforms.uBootAxis.value).toBe(axes);
      return out.leftBoot.fade!;
    }
    expect(sample()).toBe(1);
    expect(axes[2]).toBeLessThan(0);
    state.wading = true;
    expect(sample()).toBeGreaterThan(0);
    expect(sample()).toBeLessThan(1);
    state.swimming = true;
    expect(sample()).toBe(0);
    expect(out.secondaryBody.fade).toBe(0);
    expect(axes.every(x => x === 0)).toBe(true);
    state.swimming = state.wading = state.grounded = false;
    state.pos.y = state.groundHeight + 0.08;
    expect(sample()).toBeGreaterThan(0);
    expect(sample()).toBeLessThan(1);
    state.pos.y += 1;
    expect(sample()).toBe(0);
    expect(out.secondaryBody.fade).toBe(0);
    state.grounded = true;
    expect(sample()).toBe(1);
    root.visible = false;
    expect(sample()).toBe(0);
    root.visible = true;
    expect(sample(false)).toBe(0);
    expect(sample()).toBe(1);
    setContactOccluderSlot(uniforms, 0, 1, 2, 3, 0.12);
    expect(axes[2]).toBe(0);
    expect(axes[5]).toBeLessThan(0);
    updateRunnerContacts(rig, null, out);
    updateContactOccluders(uniforms, out);
    expect(axes.every(x => x === 0)).toBe(true);
    expect(out.rightBoot.radius).toBe(0);
    expect(uniforms.uContactFade.value[2]).toBe(1);
  });

  it('tracks a live sliding boot in both views without leaving a contact under the raised one', () => {
    const pilot = createPilot3DModel();
    try {
      const rig = new RunnerContacts(pilot.group), out = slots();
      const state = createEmptyOnFootState();
      state.grounded = true;
      state.parkourVerb = 'slide';
      pilot.setLocomotionContext({ grounded: true, forwardSpeedMps: 7, pilotWorldPos: state.pos });
      const pose = { leanX: 0, leanZ: 0.6, crouch: 0.8, armReach: 0.15, sailSide: 1 as const,
        windPull: 0, walkPhase: 0, breathRateHz: 0.3, agsmActive: false, boostLevel: 0, airborne: false };
      for (const firstPerson of [false, true]) {
        pilot.setFirstPersonMode(firstPerson);
        for (let i = 0; i < 20; i++) pilot.update('sliding', pose, 1 / 30, i / 30);
        updateRunnerContacts(rig, state, out);
        expect(out.leftBoot.fade).toBeLessThan(0.1);
        expect(out.rightBoot.fade).toBeGreaterThan(0.85);
        expect(out.rightBoot.z).toBeLessThan(-0.3);
      }
    } finally {
      pilot.dispose();
    }
  });
});
