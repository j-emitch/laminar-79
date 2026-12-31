import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { createFootprintDecals } from '../src/render/footprintDecals';
import { buildWorldInteractionsVisual } from '../src/render/worldInteractionsVisual';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { firstPersonFloorY, swimCeilingAt, swimChaseY, swimCraftLift } from '../src/sim/surface/swimClearance';
import {
  buildWorldInteractables, onThinIce, resetWorldInteractables, stepThinIcePatches,
  THIN_ICE_FREEBOARD, THIN_ICE_SEGMENTS, thinIceEdgeRadius, thinIceRadius, thinIceSurfaceY,
} from '../src/sim/worldInteractions';

function fjord() {
  const sim = new FluidSimEngine(1979);
  sim.initWorld({
    ...region('borealis_fjord'), encounterId: 'borealis_fjord', expedition: true,
    spawns: [{
      id: 'player', name: 'SOL-79', isPlayer: true, tier: 'chronos_dart',
      upgrades: { ...createDefaultDossier().upgrades }, autoTrim: true,
      pos: { x: 0, y: 120, z: 0 }, vel: { x: 0, y: 0, z: -48 },
    }],
  });
  sim.parkPlayerCraftAt({ x: 0, y: 120, z: 0 }, 0, false);
  return sim;
}

function approachLip(slot: number) {
  const sim = fjord(), player = createEmptyRawKeys();
  const patch = sim.getWorldInteractables().thinIcePatches[slot];
  const radius = thinIceEdgeRadius(patch, Math.PI / 2);
  const pos = { x: patch.pos.x, y: patch.pos.y - 1, z: patch.pos.z + radius + 4.2 };
  sim.deployOnFoot({ pos, vel: { x: 0, y: -1.65, z: 0 }, yaw: 0, preserveParkedCraftPos: true });
  const body = sim.getOnFootState();
  sim.setOnFootInput({ forward: true });
  for (let i = 0; i < 240 && !sim.canMantleThinIce(); i++) sim.step({ player }, FIXED_DT);
  expect(sim.canMantleThinIce()).toBe(true);
  return { sim, player, patch, body, radius };
}

describe('Borealis thin ice', () => {
  for (const sprint of [false, true]) {
    it('yields under ' + (sprint ? 'heavy' : 'standing') + ' load and releases the pilot on the threshold tick', () => {
      const sim = fjord(), player = createEmptyRawKeys();
      const patch = sim.getWorldInteractables().thinIcePatches[sprint ? 1 : 0];
      const pos = { ...patch.pos };
      if (sprint) pos.x += 4.35;
      sim.deployOnFoot({ pos, yaw: 0, vel: { x: 0, y: 0, z: 0 }, preserveParkedCraftPos: true });
      const body = sim.getOnFootState();
      expect(body.pos.y).toBeCloseTo(patch.waterHeight + THIN_ICE_FREEBOARD, 6);
      sim.setOnFootInput({ sprint });
      const steps = Math.ceil(1 / ((sprint ? .85 : .55) * FIXED_DT));
      let moving = 0;
      for (let tick = 1; tick <= steps; tick++) {
        const before = body.pos.y;
        sim.step({ player }, FIXED_DT);
        const drop = before - body.pos.y;
        expect(drop).toBeGreaterThanOrEqual(0);
        expect(drop).toBeLessThan(.033);
        if (drop > .001) moving++;
        if (tick === steps) break;
        expect(body.grounded).toBe(true);
        expect(body.surfaceKind).toBe('ice');
        expect(body.swimming).toBe(false);
        expect(body.groundHeight).toBeCloseTo(body.pos.y, 6);
        expect(body.footContactL.y).toBeCloseTo(body.pos.y, 6);
        expect(body.footContactR.y).toBeCloseTo(body.pos.y, 6);
      }
      expect(moving).toBeGreaterThan(36);
      expect(patch.fractureState).toBe('ruptured');
      expect(patch.ice!.x).toBeCloseTo(pos.x, 6);
      expect(body.grounded).toBe(false);
      expect(body.swimming).toBe(true);
      expect(body.pos.y).toBeLessThan(patch.waterHeight - .5);
      expect(body.surfaceKind).toBe('water');
      expect(body.waterDepth).toBeGreaterThan(5);
      expect(body.vel.y).toBeLessThan(-1);
      expect(body.footLockL + body.footLockR).toBe(0);

      // A free dive below the trigger volume and return used to cause a
      // second plunge, duplicate frost costs and a second rupture alert.
      for (let i = 0; i < 520; i++) {
        const before = body.pos.y;
        sim.setOnFootInput({ forward: true, crouchOrSlide: i >= 70 && i < 330, jump: i >= 330 });
        sim.step({ player }, FIXED_DT);
        expect(Math.abs(body.pos.y - before)).toBeLessThan(.044);
        expect(body.swimming).toBe(true);
      }
      expect(sim.consumeInteractableEvents().filter(e => e.thinIceRuptured)).toHaveLength(1);
      expect(patch.ice!.wakeZ).toBeLessThan(-.1);
      expect(Math.hypot(patch.ice!.wakeX, patch.ice!.wakeZ)).toBeLessThanOrEqual(.72001);
    });
  }

  it('unloads a leaping pilot and resets the fracture centre', () => {
    const sim = fjord(), player = createEmptyRawKeys();
    const registry = sim.getWorldInteractables(), p = registry.thinIcePatches[0];
    sim.deployOnFoot({ pos: { ...p.pos, z: p.pos.z - 2 }, yaw: 0, preserveParkedCraftPos: true });
    for (let i = 0; i < 210; i++) sim.step({ player }, FIXED_DT);
    const previous = p.fractureLoad;
    expect(previous).toBeGreaterThan(.94);
    sim.setOnFootInput({ jump: true });
    for (let i = 0; i < 24; i++) sim.step({ player }, FIXED_DT);
    expect(sim.getOnFootState().grounded).toBe(false);
    expect(p.fractureLoad).toBeLessThan(previous);
    expect(p.fractureState).toBe('cracking');
    resetWorldInteractables(registry);
    expect(p.ice).toEqual({ x: p.pos.x, z: p.pos.z, ruptureAgeSec: 0, wakeX: 0, wakeZ: 0 });
    expect(p.fractureState).toBe('intact');
  });

  it('braces a swimmer at the lip and plants both hands for an intentional wet mantle', () => {
    const { sim, player, body, patch } = approachLip(0);
    for (let i = 0; i < 32; i++) sim.step({ player }, FIXED_DT);
    expect(body.swimming).toBe(true);
    expect(patch.fractureLoad).toBe(0);
    expect(onThinIce(patch, body.pos.x, body.pos.z, 0)).toBe(false);
    const swimEye = body.pos.y + .94;
    expect(firstPersonFloorY(body) + .28).toBeLessThan(swimEye);
    let contact = 0, dampSteps = 0, reach = 0;
    for (let i = 0; i < 160; i++) {
      const { x, y, z } = body.pos;
      sim.setOnFootInput({ forward: true, jump: i < 18 });
      sim.step({ player }, FIXED_DT);
      if (i < 6) expect(firstPersonFloorY(body) + .28).toBeLessThan(swimEye);
      expect(Math.abs(body.pos.y - y)).toBeLessThan(.036);
      if (!body.grounded) expect(Math.hypot(body.pos.x - x, body.pos.z - z)).toBeLessThan(.044);
      expect(sim.getOnFootEvents().jumpedThisTick).toBe(false);
      if (sim.getOnFootEvents().wetBootPrintThisTick) dampSteps++;
      if (!body.grounded) {
        expect(body.parkourVerb).toBe('ledge_mantle');
        expect(patch.fractureLoad).toBe(0);
        if (sim.getMantlePhase() === 0) {
          reach++;
          if (i === 0) expect(body.contactLockL).toBeCloseTo(.1, 4);
          if (i === 29) {
            const gripX = (body.handTargetL.x + body.handTargetR.x) / 2;
            const gripZ = (body.handTargetL.z + body.handTargetR.z) / 2;
            expect(Math.hypot(body.pos.x - gripX, body.pos.z - gripZ)).toBeCloseTo(.555, 4);
            expect(body.contactLockL).toBe(1);
          }
        }
        if (body.contactLockL > .7 && body.contactLockR > .7) {
          contact++;
          expect(body.handTargetL.x).toBeLessThan(body.handTargetR.x);
          for (const hand of [body.handTargetL, body.handTargetR]) {
            expect(hand.y).toBeCloseTo(thinIceSurfaceY(patch) + .029, 5);
            expect(onThinIce(patch, hand.x, hand.z, .1)).toBe(true);
          }
        }
      } else {
        expect(body.surfaceKind).toBe('ice');
        expect(firstPersonFloorY(body)).toBeCloseTo(body.pos.y, 6);
        expect(body.parkourVerb).not.toBe('stumble');
        expect(body.pos.y).toBeCloseTo(thinIceSurfaceY(patch), 6);
      }
    }
    expect(reach).toBe(30);
    expect(contact * FIXED_DT).toBeGreaterThanOrEqual(.40);
    expect(dampSteps).toBeGreaterThan(0);
    expect(body.grounded).toBe(true);
    expect(body.swimming).toBe(false);
    expect(sim.canMantleThinIce()).toBe(false);
    sim.setOnFootInput({ forward: true, jump: true });
    sim.step({ player }, FIXED_DT);
    expect(sim.getOnFootEvents().jumpedThisTick).toBe(true);
  });

  it('lets a diver pass under intact ice, surface clear of it and return to the lip', () => {
    const { sim, player, body, patch, radius } = approachLip(1);
    const patches = sim.getWorldInteractables().thinIcePatches;
    const lid = thinIceSurfaceY(patch) - .55;
    let underneath = 0;
    for (let i = 0; i < 870; i++) {
      const y = body.pos.y;
      sim.setOnFootInput({ forward: i < 310, back: i >= 310, crouchOrSlide: i < 128, jump: i >= 155 });
      sim.step({ player }, FIXED_DT);
      expect(Math.abs(body.pos.y - y)).toBeLessThan(.05);
      expect(body.swimming).toBe(true);
      expect(body.ledgeGrabActive).toBe(false);
      if (onThinIce(patch, body.pos.x, body.pos.z, 0)) {
        underneath++;
        expect(body.pos.y + 1.4).toBeLessThan(lid);
        expect(swimCeilingAt(body.pos.x, body.pos.y, body.pos.z, [], .35, patches)).toBeCloseTo(lid, 5);
      }
    }
    expect(underneath).toBeGreaterThan(100);
    expect(patch.fractureLoad).toBe(0);
    expect(body.pos.z).toBeGreaterThan(patch.pos.z + radius + 3);
    expect(body.pos.y).toBeGreaterThan(patch.pos.y - 1.1);
    sim.setOnFootInput({ forward: true, back: false, jump: false });
    for (let i = 0; i < 550 && !sim.canMantleThinIce(); i++) sim.step({ player }, FIXED_DT);
    expect(sim.canMantleThinIce()).toBe(true);
  });

  it('washes only the wet front and the broken sheet out of the track buffer', () => {
    const registry = buildWorldInteractables('borealis_fjord', () => 8, () => 20);
    const p = registry.thinIcePatches[0];
    const marks = createFootprintDecals({ maxCount: 8 });
    try {
      const stamp = { ...p.pos, y: thinIceSurfaceY(p), headingRad: 0, surface: 'ice' as const, wetStep: true };
      const centre = marks.stamp(stamp);
      const rim = marks.stamp({ ...stamp, x: stamp.x + 5 });
      marks.stamp({ ...stamp, x: stamp.x + 29 });
      marks.stamp({ ...stamp, surface: 'dock' });
      marks.stamp({ ...stamp, y: stamp.y + 4 });
      marks.washThinIceTracks(p);
      expect(marks.getActiveCount()).toBe(5);
      p.fractureLoad = .8;
      marks.washThinIceTracks(p);
      expect(marks.getSlotSnapshot(centre)?.inUse).toBe(false);
      expect(marks.getSlotSnapshot(rim)?.inUse).toBe(true);
      p.fractureState = 'ruptured';
      marks.washThinIceTracks(p);
      marks.update(FIXED_DT);
      expect(marks.getSlotSnapshot(rim)?.inUse).toBe(false);
      expect(marks.getActiveCount()).toBe(3);
      expect(swimCeilingAt(p.pos.x, 18, p.pos.z, [], 1, registry.thinIcePatches)).toBe(Infinity);
    } finally {
      marks.dispose();
    }
  });

  it('dives beside a parked craft without lowering the lens into the hull or the swimmer', () => {
    const ship = { x: -10.4, z: -93.5, halfSpan: 4.9, foreLength: 5.4, aftLength: 5.4 };
    const swimmer = { x: -14, y: 19.1, z: -102 };
    const boom = { x: -14, y: 21, z: -98.1 };
    expect(swimChaseY(21, swimmer.y, 20, 8, .12)).toBe(21);
    swimmer.y = 18.42;
    const below = swimChaseY(21, swimmer.y, 20, 8, .12);
    expect(below).toBeLessThan(19.7);
    expect(swimChaseY(21, swimmer.y, 20, 19.4, .12)).toBeGreaterThanOrEqual(19.8 - 1e-6);
    expect(swimCraftLift(boom, swimmer, 20, ship)).toBe(0);
    expect(boom.z).toBeLessThan(-98.1);
    // A stationary dive beside the longest hull must also leave the
    // overhead view without dropping the camera into the deployed bow.
    const dart = { ...ship, halfSpan: 5.2, foreLength: 6.33, aftLength: 5.38 };
    let previous = 1;
    for (let cm = 55; cm <= 160; cm++) {
      swimmer.y = 20 - cm / 100;
      const lens = { x: swimmer.x, y: below, z: swimmer.z + 4.6 };
      const lift = swimCraftLift(lens, swimmer, 20, dart);
      if (lift < 1) expect(Math.hypot(lens.x - dart.x, lens.z - dart.z)).toBeGreaterThan(dart.foreLength + .36);
      expect(Math.abs(lift - previous)).toBeLessThan(.05);
      previous = lift;
    }
    expect(previous).toBe(0);
    for (let d = 6; d <= 12; d += .5) {
      swimmer.z = ship.z - d;
      for (let i = 0; i < 32; i++) {
        const a = i * Math.PI / 16;
        const lens = { x: swimmer.x + Math.sin(a) * 4.6, y: below, z: swimmer.z + Math.cos(a) * 4.6 };
        const lift = swimCraftLift(lens, swimmer, 20, ship);
        const hullGap = Math.hypot(lens.x - ship.x, lens.z - ship.z) - ship.foreLength;
        if (hullGap < .36) expect(lift).toBe(1);
        expect(Math.hypot(lens.x - swimmer.x, lens.z - swimmer.z)).toBeGreaterThan(1.6);
      }
    }
  });

  it('matches the rendered rim and flex to the contact surface while keeping a single ice mesh', () => {
    const registry = buildWorldInteractables('borealis_fjord', () => 8, () => 20);
    const p = registry.thinIcePatches[0];
    const visual = buildWorldInteractionsVisual(registry);
    try {
      const mesh = visual.group.getObjectByName('world_interactables_thin_ice') as THREE.Mesh;
      const g = mesh.geometry, pos = g.getAttribute('position'), ao = g.getAttribute('aAO');
      const u = visual.thinIceMaterial!.uniforms;
      const closed = g.drawRange.count, closedStart = g.drawRange.start;
      const idx = g.index!, cues = g.getAttribute('aCueState');
      const areas = [0, 0];
      // A crossed diagonal in the cut pattern opens a spur through the
      // bending surface. Check every top triangle and the full rim area.
      for (let i = closedStart; i < closedStart + closed; i += 3) {
        const a = idx.getX(i), b = idx.getX(i + 1), c = idx.getX(i + 2);
        if (Math.min(ao.getX(a), ao.getX(b), ao.getX(c)) < .5) continue;
        const area = ((pos.getZ(b) - pos.getZ(a)) * (pos.getX(c) - pos.getX(a))
          - (pos.getX(b) - pos.getX(a)) * (pos.getZ(c) - pos.getZ(a))) / 2;
        expect(area).toBeGreaterThan(0);
        areas[cues.getX(a)] += area;
      }
      const step = 2 * Math.PI / THIN_ICE_SEGMENTS;
      registry.thinIcePatches.forEach((patch, slot) => {
        let area = 0;
        for (let i = 0; i < THIN_ICE_SEGMENTS; i++) {
          const a = (i + .5) * step;
          area += thinIceRadius(patch, a) * thinIceRadius(patch, a + step) * Math.sin(step) / 2;
        }
        expect(areas[slot]).toBeCloseTo(area, 3);
      });
      let edges = 0;
      for (let i = 0; i < pos.count; i++) {
        if (ao.getX(i) > .5) continue;
        const rim = registry.thinIcePatches[cues.getX(i)];
        // The skirt foot flares by 0.96 / 0.90 relative to the top.
        const x = (pos.getX(i) - rim.pos.x) * .90 / .96;
        const z = (pos.getZ(i) - rim.pos.z) * .90 / .96;
        for (const s of [.999, 1.001]) {
          expect(onThinIce(rim, rim.pos.x + x * s, rim.pos.z + z * s, 0)).toBe(s < 1);
        }
        edges++;
      }
      expect(edges).toBeGreaterThanOrEqual(2 * THIN_ICE_SEGMENTS);
      const load = { ...p.pos, x: p.pos.x - 3 };
      for (let i = 0; i < 230; i++) {
        stepThinIcePatches(registry, load, .16, FIXED_DT);
        visual.update(i * FIXED_DT, load);
        const pressure = u.uIcePressure.value[0];
        expect(pressure.x).toBe(load.x);
        expect(pressure.y).toBe(load.z);
        expect(p.pos.y + THIN_ICE_FREEBOARD - pressure.z).toBeCloseTo(thinIceSurfaceY(p), 6);
        expect(u.uIcePressure.value[1].z).toBe(0);
      }
      expect(g.drawRange.count).toBeGreaterThan(closed);
      expect(g.drawRange.count / 3).toBeLessThanOrEqual(3150);
      expect(u.uIcePressure.value[0].w).toBeGreaterThan(0);
      expect(visual.thinIceMaterial!.forceSinglePass).toBe(true);
      // No wake from standing still, nor from a stroke too deep to disturb
      // the ice. Moving in the opening affects only this patch.
      const wake = u.uIceWake.value[0];
      expect(wake.length()).toBe(0);
      const stroke = { x: 1.2, y: 0, z: -1.6 };
      const swimmer = { ...load, y: 16 };
      stepThinIcePatches(registry, swimmer, .16, FIXED_DT, false, false, stroke);
      expect(p.ice!.wakeZ).toBe(0);
      swimmer.y = 19;
      for (let i = 0; i < 36; i++) {
        swimmer.x += stroke.x * FIXED_DT;
        swimmer.z += stroke.z * FIXED_DT;
        stepThinIcePatches(registry, swimmer, .16, FIXED_DT, false, false, stroke);
      }
      visual.update(2.25);
      expect(wake.x).toBeGreaterThan(.1);
      expect(wake.y).toBeCloseTo(wake.x * stroke.z / stroke.x, 6);
      expect(u.uIceWake.value[1].length()).toBe(0);
      // The foot solver stops during a vehicle swap. Debris still settles.
      const age = p.ice!.ruptureAgeSec;
      visual.update(3);
      expect(u.uIcePressure.value[0].w).toBeGreaterThan(1);
      expect(p.ice!.ruptureAgeSec).toBe(age);
      const all = idx.count;
      const q = registry.thinIcePatches[1];
      for (let i = 0; i < 230; i++) stepThinIcePatches(registry, q.pos, .16, FIXED_DT);
      visual.update(4);
      expect(q.fractureState).toBe('ruptured');
      expect(g.drawRange).toEqual({ start: 0, count: all });
      expect(all / 3).toBeLessThanOrEqual(4900);
      resetWorldInteractables(registry);
      visual.update(0);
      expect(g.drawRange).toEqual({ start: closedStart, count: closed });
      expect(g.index).toBe(idx);
      expect(u.uIcePressure.value[0].z).toBe(0);
      expect(wake.length()).toBe(0);
    } finally {
      visual.dispose();
    }
  });
});
