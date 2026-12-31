import { Mesh, ShaderMaterial, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { getParkourCourseByWorld } from '../src/sim/parkourRunnerbot';
import { resolveCoursePiece, type WorldOBB } from '../src/sim/surface/parkourTypes';
import { createWindsurfState } from '../src/speeders/windsurfDynamics';
import { createWindsurfVisual, type WindsurfVisual } from '../src/speeders/windsurfModel';

const chimney = getParkourCourseByWorld('twin_mirrors')!.pieces.find(p => p.id === 'tm_seastack_chimney')!;

// Check the actual rendered vertices, including mast cap, both boom rails
// and telltale. Reserve space for the shader's pressure and flutter terms.
function clearance(rig: WindsurfVisual, walls: readonly WorldOBB[]) {
  const p = new Vector3();
  let gap = Infinity, sail = Infinity;
  rig.group.updateMatrixWorld(true);
  rig.rigPivot.traverse(mesh => {
    if (!(mesh instanceof Mesh)) return;
    const cloth = mesh.name === 'windsurf-mylar-sail';
    if (cloth) {
      const { uSailTrim } = (mesh.material as ShaderMaterial).uniforms;
      expect(Math.abs(uSailTrim.value)).toBeLessThanOrEqual(.2);
    }
    const vertices = mesh.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      p.fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld);
      for (const b of walls) {
        const x = p.x - b.cx, z = p.z - b.cz;
        const distance = Math.max(Math.abs(x*b.rx + z*b.rz) - b.hx, Math.abs(x*b.fx + z*b.fz) - b.hz);
        if (cloth) sail = Math.min(sail, distance);
        gap = Math.min(gap, distance);
      }
    }
  });
  expect(gap).toBeGreaterThan(0);
  // 0.2 * (max draft 0.376 + twist 0.393) + 1.45 * max flutter
  // 0.087 plus a small aft-axis displacement is less than 0.285 m.
  expect(sail).toBeGreaterThan(.285);
  expect(Number.isFinite(sail)).toBe(true);
}

function loaded(x: number, z: number, heading: number, heel: number, angle: number) {
  const ws = createWindsurfState({ x, y: 50.87, z }, heading);
  ws.active = ws.foiling = ws.isOverWater = true;
  ws.vel.z = -34 * Math.cos(heading);
  ws.vel.x = -34 * Math.sin(heading);
  ws.heelRad = heel;
  ws.pitchRad = .21;
  ws.sailAngleRad = angle;
  ws.apparentWindAngleRad = Math.sign(angle) * Math.PI/2;
  ws.apparentWindSpeed = 44;
  return ws;
}

it('sheets clear of both sides of the Pelagia chimney without widening the hull collision', () => {
  const rig = createWindsurfVisual();
  try {
    rig.setContactPieces([chimney]);
    let time = 0;
    for (const x of [395.288, 397.562, 398, 398.438, 400.712]) {
      for (const heading of [0, .31, Math.PI, Math.PI - .31]) {
        for (const heel of [-.43, .43]) {
          for (const angle of [-.93, .93]) {
            const ws = loaded(x, -420, heading, heel, angle);
            const before = structuredClone(ws);
            rig.update(ws, 1/60, ++time);
            clearance(rig, chimney.extraObbs);
            expect(ws).toEqual(before);
          }
        }
      }
    }
  } finally {
    rig.dispose();
  }
});

it('also clears rotated side faces and end caps, and leaves high jumps alone', () => {
  const rig = createWindsurfVisual();
  try {
    let time = 0;
    for (const yaw of [.74, -2.1]) {
      const wall = resolveCoursePiece({
        kind: 'wall', id: 'tilted', x: 0, z: 0, yaw, height: 6, width: .28, depth: 18,
        biomeTag: 'saturnia_spires',
      }, () => 50, () => -999);
      rig.setContactPieces([wall]);
      const b = wall.obb;
      for (const sign of [-1, 1]) {
        for (const end of [false, true]) {
          const d = sign * ((end ? b.hz : b.hx) + .712);
          const ws = loaded(d*(end ? b.fx : b.rx), d*(end ? b.fz : b.rz), yaw + (end ? Math.PI/2 : 0), .43, -.93);
          rig.update(ws, 1/60, ++time);
          clearance(rig, [b]);
          ws.pos.y = wall.deckY + 1;
          rig.update(ws, 1/60, ++time);
          expect(Math.abs(rig.rigPivot.rotation.z)).toBe(0);
          expect(rig.rigPivot.rotation.x).toBeGreaterThan(0);
        }
      }
    }
  } finally {
    rig.dispose();
  }
});

it('holds a loaded tack inside the channel and resumes the hand transfer beyond the exit', () => {
  const rig = createWindsurfVisual();
  try {
    rig.setContactPieces([chimney]);
    const ws = loaded(398.438, -420, 0, -.38, .65);
    rig.update(ws, 1/60, 1);
    ws.sailAngleRad = -.65;
    for (let i = 1; i <= 65; i++) {
      rig.update(ws, 1/60, 1 + i/60);
      expect(rig.getRiderTrim()).toBe(1);
    }
    clearance(rig, chimney.extraObbs);
    ws.pos.z -= 20;
    for (let i = 66; i <= 130; i++) rig.update(ws, 1/60, 1 + i/60);
    expect(rig.getRiderTrim()).toBe(-1);
    expect(Math.abs(rig.rigPivot.rotation.z)).toBe(0);
  } finally {
    rig.dispose();
  }
});

it('keeps the same tangent when steering past head-on and releases smoothly', () => {
  const rig = createWindsurfVisual();
  try {
    rig.setContactPieces([chimney]);
    const ws = loaded(400.712, -420, 1.35, .43, .65);
    rig.update(ws, 1/60, 1);
    for (let i = 1; i <= 80; i++) {
      const before = rig.group.rotation.y;
      ws.headingRad = 1.35 + .03 * Math.min(i, 20);
      if (i > 45) ws.pos.x += .4;
      rig.update(ws, 1/60, 1 + i/60);
      expect(Math.abs(rig.group.rotation.y - before)).toBeLessThan(.101);
    }
    expect(rig.group.rotation.y).toBeCloseTo(ws.headingRad, 5);
  } finally {
    rig.dispose();
  }
});

it('threads the bend beside the chimney without swapping tacks or clipping the earlier wall', () => {
  const pieces = getParkourCourseByWorld('twin_mirrors')!.pieces.filter(p => p.isWallRunnable);
  const faces = pieces.flatMap(p => p.extraObbs.length ? p.extraObbs : [p.obb]);
  const rig = createWindsurfVisual();
  try {
    rig.setContactPieces(pieces);
    const mast = rig.group.getObjectByName('windsurf-mast-group')!;
    const pin = new Vector3();
    let hull = Infinity, sail = Infinity, time = 0;
    for (const [x, z, heading] of [
      [395.08, -411.48, 0], [395.26, -411.66, -.31],
      [397.06, -410.58, .26], [397.24, -410.22, 3.66],
    ]) {
      for (const tack of [-1, 1]) {
        const ws = loaded(x, z, heading, tack * .45, tack * .75);
        rig.update(ws, 1/60, ++time);
        mast.getWorldPosition(pin);
        const yaw = rig.group.rotation.y;
        expect(tack * mast.rotation.y).toBeGreaterThan(0);
        // Measure the two axes directly. The reserve includes the width
        // of the deck, the boom rails and the moving cloth.
        for (const b of faces) {
          const gap = (x: number, z: number) => Math.hypot(
            Math.max(0, Math.abs(x - b.cx) - b.hx),
            Math.max(0, Math.abs(z - b.cz) - b.hz),
          );
          const angle = yaw + mast.rotation.y;
          for (let i = 0; i <= 40; i++) {
            const u = 2.6 * i / 40 - 1.3, v = 2.12 * i / 40;
            hull = Math.min(hull, gap(x + u * Math.sin(yaw), z + u * Math.cos(yaw)));
            sail = Math.min(sail, gap(pin.x + v * Math.sin(angle), pin.z + v * Math.cos(angle)));
          }
        }
      }
    }
    expect(hull).toBeGreaterThan(.389);
    expect(sail).toBeGreaterThan(.299);
  } finally {
    rig.dispose();
  }
});
