import { describe, expect, it } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { FIXED_DT, FluidSimEngine } from '../src/sim/engine';
import { BoardContacts } from '../src/sim/surface/boardContacts';
import { resolveCoursePiece } from '../src/sim/surface/parkourTypes';
import { createEmptySpeederControl } from '../src/sim/vehicleMode';

function wall(yaw = 0, x = 0) {
  return resolveCoursePiece({
    kind: 'wall', id: 'test-wall', x, z: 0, yaw, height: 5, width: 0.28, depth: 18,
    biomeTag: 'saturnia_spires',
  }, () => 0, () => -999);
}

describe('board contact at speed', () => {
  it('stops on the approach side of a thin, rotated wall even at 100 m/s', () => {
    for (const yaw of [0, 0.7, 1.86, -2.2]) {
      const p = wall(yaw);
      const { rx, rz } = p.obb;
      const from = { x: 2 * rx, y: 1, z: 2 * rz };
      const pos = { x: -3 * rx, y: 1, z: -3 * rz };
      const vel = { x: -100 * rx, y: 0, z: -100 * rz };
      const contact = new BoardContacts();
      // The farther face is listed first.
      expect(contact.resolve([wall(yaw, -rx * 1.1), p], from, pos, vel, yaw, .05)).toBe(true);
      expect(pos.x * rx + pos.z * rz).toBeCloseTo(.852, 4);
      expect(Math.hypot(vel.x, vel.z)).toBeLessThan(1e-6);
      expect(contact.carve).toBe(false);
    }
  });

  it('leaves a jump that clears the top completely alone', () => {
    const p = wall();
    const from = { x: 2, y: p.deckY + 1, z: 0 };
    const pos = { ...from, x: -3 };
    const vel = { x: -100, y: 0, z: 0 };
    expect(new BoardContacts().resolve([p], from, pos, vel, 1.57, .05)).toBe(false);
    expect(pos.x).toBe(-3);
    expect(vel.x).toBe(-100);
  });

  it('resolves both axes in a corner and does not credit an obstructed carve', () => {
    const from = { x: 1.1, y: 1, z: 1.9 };
    const pos = { x: .68, y: 1, z: .4 };
    const vel = { x: -8.4, y: 0, z: -30 };
    const contact = new BoardContacts();
    const corner = [wall(), wall(Math.PI / 2)];
    expect(contact.resolve(corner, from, pos, vel, .27, .05)).toBe(true);
    expect(pos.x).toBeGreaterThan(.84);
    expect(pos.z).toBeGreaterThan(.84);
    expect(contact.carve).toBe(false);
  });

  it('requires separation before a second wall reward', () => {
    const contact = new BoardContacts();
    const p = wall();
    const hit = () => contact.resolve([p], { x: 1, y: 1, z: 0 }, { x: .75, y: 1, z: -1 },
      { x: -5, y: 0, z: -20 }, .245, .05);
    expect(hit()).toBe(true);
    expect(contact.carve).toBe(true);
    for (let i = 0; i < 25; i++) {
      expect(hit()).toBe(true);
      expect(contact.carve).toBe(false);
    }
  });

  it.each(['hoverboard', 'windsurf'] as const)('lets %s run the real Pelagia chimney gap and bank once', mode => {
    const sim = new FluidSimEngine(1979);
    sim.initWorld({
      ...region('twin_mirrors'), encounterId: 'twin_mirrors', expedition: true,
      spawns: [{
        id: 'rider', name: 'Rider', isPlayer: true, autoTrim: true, tier: 'sol_drifter',
        upgrades: createDefaultDossier().upgrades,
        pos: { x: 0, y: 120, z: 0 }, vel: { x: 0, y: 0, z: 0 },
      }],
    });
    sim.deploySpeeder(mode, { x: 398, y: 50.9, z: -413 }, Math.atan2(6, 29));
    const b = mode === 'windsurf' ? sim.getWindsurfState() : sim.getHoverboardState();
    Object.assign(b.vel, { x: -6, y: 0, z: -29 });
    const input = createEmptySpeederControl();
    input.forward = true;
    let count = 0;
    for (let i = 0; i < 75; i++) {
      sim.stepSpeeder(input, FIXED_DT);
      if (b.trickTriggeredThisTick && b.trickLabel === 'WALL CARVE') count++;
      if (b.pos.z > -428) {
        expect(b.pos.x).toBeGreaterThan(397.55);
        expect(b.pos.x).toBeLessThan(398.45);
      }
    }
    expect(count).toBe(1);
    expect(b.pos.z).toBeLessThan(-428);
    expect(b.vel.z).toBeLessThan(-26);
    expect(sim.getSkillSequenceState('rider')?.chainRank).toBe(1);
  });
});
