import * as fs from 'node:fs';
import * as path from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { ENCOUNTERS } from '../src/campaign/encounters';
import { AeroVisualsSystem } from '../src/render/aeroVisuals';
import { buildDepthScenery } from '../src/render/depthScenery';
import { buildParkourMeshes } from '../src/render/surface/parkourMeshes';
import { WorldRenderer } from '../src/render/worldRenderer';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { vec3 } from '../src/sim/math';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';
import { TerrainField } from '../src/sim/terrain';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function stubCanvasDocument(): void {
  const grad = { addColorStop: () => {} };
  const ctx = new Proxy(
    {
      measureText: (t: string) => ({ width: t.length * 6 }),
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      createPattern: () => null,
      getLineDash: () => [],
      createImageData: (w: number, h: number) => ({
        width: Math.max(1, w),
        height: Math.max(1, h),
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
      }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        width: Math.max(1, w),
        height: Math.max(1, h),
        data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
      }),
    } as Record<string, unknown>,
    {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return () => {};
      },
      set(target, prop, value) {
        target[prop as string] = value;
        return true;
      },
    }
  );
  vi.stubGlobal('document', {
    createElement: () => ({
      width: 512,
      height: 320,
      style: {},
      getContext: () => ctx,
    }),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('R19 render disposal, Mach cone gating, thin-ice skirt, sunDir sync & vine post cue', () => {
  it('disposes every EmbodiedPilotRig InstancedMesh exactly once in disposeCockpit and detaches pilotRig.group', () => {
    stubCanvasDocument();
    const realDisposeCockpit = (
      WorldRenderer.prototype as unknown as {
        disposeCockpit(cockpit: ReturnType<typeof buildCockpitForTier>): void;
      }
    ).disposeCockpit;

    const cockpit = buildCockpitForTier('sol_drifter');
    const pilotGroup = cockpit.pilotRig.group;
    expect(pilotGroup.parent).toBe(cockpit.root);

    const pilotInsts: THREE.InstancedMesh[] = [];
    pilotGroup.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) pilotInsts.push(obj);
    });
    expect(pilotInsts.length).toBe(5);

    const origDispose = THREE.InstancedMesh.prototype.dispose;
    const disposeCounts = new Map<THREE.InstancedMesh, number>();
    vi.spyOn(THREE.InstancedMesh.prototype, 'dispose').mockImplementation(function (
      this: THREE.InstancedMesh
    ) {
      disposeCounts.set(this, (disposeCounts.get(this) ?? 0) + 1);
      return origDispose.call(this);
    });

    const fakeRenderer = {
      cockpitSunLightMode: 'cockpit',
      cockpitSunLight: null,
      cockpitSunLightOrigParent: null,
      cockpitSunLightTargetOrigParent: null,
      activeCanopyUniforms: null,
    };
    realDisposeCockpit.call(fakeRenderer, cockpit);

    expect(pilotGroup.parent).toBeNull();
    for (const inst of pilotInsts) {
      expect(disposeCounts.get(inst)).toBe(1);
    }
    for (const [inst, count] of disposeCounts) {
      expect(count, `InstancedMesh ${inst.name || inst.uuid} disposed more than once`).toBe(1);
    }
  });

  it('skips depthScenery descendants in collectWorldInstancedDisposables so forest disposes exactly once', () => {
    const terrain = new TerrainField({ biome: 'calypso_canyon' });
    const bed = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial());
    const water = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), new THREE.MeshBasicMaterial());
    const depths = buildDepthScenery(terrain, bed, water, new THREE.Vector3(0, 1, 0));

    const worldGroup = new THREE.Group();
    worldGroup.add(depths.root);

    const nestedGroup = new THREE.Group();
    const nestedDepthInst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
      1
    );
    nestedGroup.add(nestedDepthInst);
    depths.root.add(nestedGroup);

    const siblingInst = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
      2
    );
    worldGroup.add(siblingInst);

    const depthInsts: THREE.InstancedMesh[] = [];
    depths.root.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh) depthInsts.push(obj);
    });
    expect(depthInsts.length).toBeGreaterThanOrEqual(2);

    const origDispose = THREE.InstancedMesh.prototype.dispose;
    const disposeCounts = new Map<THREE.InstancedMesh, number>();
    vi.spyOn(THREE.InstancedMesh.prototype, 'dispose').mockImplementation(function (
      this: THREE.InstancedMesh
    ) {
      disposeCounts.set(this, (disposeCounts.get(this) ?? 0) + 1);
      return origDispose.call(this);
    });

    const mock = {
      depths,
      worldGroup,
      encounterDisposables: [depths] as Array<{ dispose(): void }>,
    };

    const collect = (
      WorldRenderer.prototype as unknown as {
        collectWorldInstancedDisposables(this: typeof mock): void;
      }
    ).collectWorldInstancedDisposables;
    const disposeEncounterResources = (
      WorldRenderer.prototype as unknown as {
        disposeEncounterResources(this: typeof mock): void;
      }
    ).disposeEncounterResources;

    collect.call(mock);
    for (const inst of depthInsts) {
      expect(mock.encounterDisposables.includes(inst)).toBe(false);
    }
    expect(mock.encounterDisposables.includes(siblingInst)).toBe(true);

    // Also ensure duplicate depths entries stay deduplicated in disposeEncounterResources.
    mock.encounterDisposables.push(depths);
    disposeEncounterResources.call(mock);

    const forestInsts = depthInsts.filter((inst) => inst !== nestedDepthInst);
    expect(forestInsts.length).toBeGreaterThanOrEqual(1);
    for (const forest of forestInsts) {
      expect(disposeCounts.get(forest)).toBe(1);
    }
    expect(disposeCounts.get(siblingInst)).toBe(1);
    // nestedDepthInst is not owned by DepthScenery.dispose() and was skipped by collectWorldInstancedDisposables.
    nestedDepthInst.dispose();
    bed.geometry.dispose();
    (bed.material as THREE.Material).dispose();
    water.geometry.dispose();
    (water.material as THREE.Material).dispose();
  });

  it('gates Mach cone by air density, supersonic decay, and reentry heat while keeping transonic M=1.02 vivid', () => {
    const enc = ENCOUNTERS[0];
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      ...enc,
      encounterId: enc.id,
      expedition: true,
      spawns: [
        {
          id: 'player',
          name: 'Pilot',
          isPlayer: true,
          tier: 'chronos_dart',
          upgrades: {
            governorStripped: false,
            counterRotatingRotor: false,
            harmonicCapacitor: false,
            vortexSculptor: false,
            laminarBoundaryPump: false,
          },
          pos: vec3(0, 200, 0),
          vel: vec3(0, 0, -340),
          autoTrim: true,
        },
      ],
    });
    sim.step({}, FIXED_DT);
    const player = sim.getPlayer()!;
    const sunDir = { x: 0.4, y: 0.7, z: -0.5 };
    const sunColor = new THREE.Color(0xffffff);
    const aero = new AeroVisualsSystem();
    const coneMesh = aero.machConeGroup.children.find(
      (c): c is THREE.Mesh => c instanceof THREE.Mesh && !(c instanceof THREE.InstancedMesh)
    )!;
    expect(coneMesh).toBeDefined();

    const stepState = (mach: number, density: number, heat: number, frames = 12) => {
      player.aero.machNumber = mach;
      player.aero.airspeed = mach * 340.3;
      player.aero.shockCompression = 0.6;
      player.aero.reentryHeatFactor = heat;
      player.flowSample = {
        ...player.flowSample,
        density,
      };
      for (let i = 0; i < frames; i++) {
        aero.update(player, player.pos, player.quat, 0, sunDir, sunColor, 0.08, {
          reentryHeatFactor: heat,
        });
      }
    };

    try {
      // Transonic in air stays vivid and visible
      stepState(1.02, 0.6, 0, 12);
      expect(coneMesh.visible).toBe(true);
      const transonicMat = coneMesh.material as THREE.ShaderMaterial;
      expect(transonicMat.uniforms.uIntensity.value).toBeGreaterThan(0.5);

      // Vacuum high Mach forces targetMachCone = 0 and hides cone
      stepState(2.4, 0, 0, 30);
      expect(coneMesh.visible).toBe(false);

      // Reentry high Mach & heat forces targetMachCone = 0 and hides cone
      stepState(1.02, 0.6, 0, 12);
      expect(coneMesh.visible).toBe(true);
      stepState(5.5, 0.2, 0.88, 30);
      expect(coneMesh.visible).toBe(false);
    } finally {
      aero.dispose();
    }
  });

  it('uses smoothstep(0.85, 0.96, abs(iceN.y)) in THIN_ICE_FRAG', () => {
    const src = fs.readFileSync(
      path.join(REPO_ROOT, 'src/render/worldInteractionsVisual.ts'),
      'utf8'
    );
    expect(src).toContain('float isSkirt = 1.0 - smoothstep(0.85, 0.96, abs(iceN.y));');
    expect(src).not.toContain('smoothstep(0.65, 0.90, abs(iceN.y))');
  });

  it('syncs worldInteractionsVisual sunDir in applyClimateAtmosphere and syncEncounterWorld', () => {
    const src = fs.readFileSync(path.join(REPO_ROOT, 'src/render/worldRenderer.ts'), 'utf8');
    expect(src).toMatch(/this\.worldInteractionsVisual\?\.setSunDir\?\.\(this\.sunDir\);/);
    expect(src).toMatch(/this\.worldInteractionsVisual\.setSunDir\?\.\(this\.sunDir\);/);
  });

  it('gives buildVinePostGeometry() zero collar cue across all vertices', () => {
    const vine = resolveCoursePiece(
      {
        id: 'r19_vine_post_cue',
        kind: 'vine_anchor',
        biomeTag: 'calypso_canyon',
        x: 0,
        z: 0,
        yaw: 0,
        width: 1.2,
        depth: 1.2,
        height: 0.45,
        elevationOffset: 10.5,
        ropeLength: 7.2,
      },
      () => 10
    );
    const handle = buildParkourMeshes([vine]);
    try {
      expect(handle.vinePostMesh).not.toBeNull();
      const cueAttr = handle.vinePostMesh!.geometry.getAttribute('aCueMask') as THREE.BufferAttribute;
      expect(cueAttr.count).toBeGreaterThan(0);
      for (let i = 0; i < cueAttr.count; i++) {
        expect(cueAttr.getX(i)).toBe(0);
      }
    } finally {
      handle.dispose();
    }
  });
});
