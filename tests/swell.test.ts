import { Mesh, ShaderMaterial, Vector3 } from 'three';
import { buildDepthScenery } from '../src/render/depthScenery';
import { expect, it } from 'vitest';
import { region } from '../src/campaign/expedition';
import { buildHyperRealWater } from '../src/render/environmentBuilders';
import { outerGrid } from '../src/render/outerTerrain';
import { FluidSimEngine } from '../src/sim/engine';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { vec3, vLen, vSub, vDot } from '../src/sim/math';
import { angularFrequency, groupVelocity, oceanGravity, surfaceAt, SWELL_EPOCH, SWELL_GLSL, SWELLS, waveGroup, waveVertex } from '../src/sim/swell';
import { groundProximity, TerrainField } from '../src/sim/terrain';
import { skim } from '../src/sim/depths';
import type { CraftTierId } from '../src/sim/types';

function pelagia(tier: CraftTierId = 'sol_drifter', x = 330, z = 710) {
  const sim = new FluidSimEngine(1979);
  const enc = region('twin_mirrors');
  sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns: [{
    name: 'Pilot', id: 'p', tier, isPlayer: true,
    pos: vec3(x, enc.terrainConfig.waterLevel! + 8, z), vel: vec3(0, -10, -76),
    upgrades: { governorStripped: false, harmonicCapacitor: false, vortexSculptor: false, counterRotatingRotor: false },
  }] });
  return sim;
}

it.each(['twin_mirrors', 'free_flight'] as const)('uses local gravity for the individual waves and the travelling packet in %s', id => {
  const world = region(id), gravity = world.planetarySystem.surfaceGravity;
  const terrain = new TerrainField(world.terrainConfig);
  expect(oceanGravity(terrain)).toBe(gravity);
  const lead = SWELLS[0];
  for (const train of SWELLS) {
    const k = 2 * Math.PI / train.length;
    expect(angularFrequency(train, gravity)).toBeCloseTo(train.speed * Math.sqrt(gravity * k), 12);
  }
  const speed = lead.speed * Math.sqrt(gravity * lead.length / (2 * Math.PI)) / 2;
  expect(groupVelocity(gravity)).toBeCloseTo(speed, 12);
  const x = 380, z = 170, t = 5, dt = .0001;
  const packet = waveGroup(x, z, t, gravity);
  expect(packet.amplitude).toBeGreaterThan(0);
  expect(packet.amplitude).toBeLessThan(1);
  expect(waveGroup(x + speed / lead.dx, z, t + 1, gravity).amplitude).toBeCloseTo(packet.amplitude, 10);
  const before = waveGroup(x, z, t - dt, gravity), after = waveGroup(x, z, t + dt, gravity);
  expect((after.amplitude - before.amplitude) / (2 * dt)).toBeCloseTo(packet.rate, 8);
  const vertex = (time: number) => waveVertex(terrain, x, z, time, false, 1);
  const centre = vertex(t), a = vertex(t - dt), b = vertex(t + dt);
  expect(vLen(centre.velocity)).toBeGreaterThan(.01);
  for (const key of ['x', 'y', 'z'] as const) {
    expect((b.pos[key] - a.pos[key]) / (2 * dt)).toBeCloseTo(centre.velocity[key], 6);
  }
});

it('intersects displaced GPU triangles including both diagonals, edges and the coarse outer grid', () => {
  const sim = pelagia();
  const resources: Array<{dispose(): void}> = [];
  const water = buildHyperRealWater(sim.terrain, sim.climate.config, resources)!;
  expect(water.mesh.material).toMatchObject({ vertexShader: expect.stringContaining(SWELL_GLSL) });
  const gravity = region('twin_mirrors').planetarySystem.surfaceGravity;
  expect(water.mesh.material).toMatchObject({ vertexShader: expect.stringContaining(`sqrt(${gravity} / k)`) });
  expect(water.mesh.material).toMatchObject({ vertexShader: expect.stringContaining(`(uTime + ${SWELL_EPOCH})`) });
  const depth = buildDepthScenery(sim.terrain, new Mesh(), water.mesh, new Vector3(0, 1, 0));
  const underside = depth.root.getObjectByName('Waterline');
  if (!(underside instanceof Mesh && underside.material instanceof ShaderMaterial)) throw Error('missing submerged face');
  expect(underside.geometry).toBe(water.mesh.geometry);
  expect(underside.material.uniforms.uTime).toBe(water.uniforms.uTime);
  expect(underside.material.vertexShader).toContain(SWELL_GLSL);
  const rim = outerGrid(water.mesh.geometry, sim.terrain, true);
  const ocean = new Mesh(rim), land = new Mesh();
  let released = false;
  rim.addEventListener('dispose', () => { released = true; });
  depth.includeRim(ocean, true);
  depth.includeRim(land, false);
  depth.update(vec3(2220, 30, 70), 24, 12);
  expect(ocean.visible || land.visible).toBe(false);
  const outer = depth.root.getObjectByName('Outer waterline');
  if (!(outer instanceof Mesh)) throw Error('missing outer refracting surface');
  expect(outer.geometry).toBe(rim);
  expect(outer.material).toBe(underside.material);
  depth.dispose();
  expect(ocean.visible && land.visible).toBe(true);
  expect(released).toBe(false);
  let checked = 0;
  for (const grid of [water.mesh.geometry, rim]) {
    const { position, aSwell, aFlowDir, aRiverMask } = grid.attributes;
    const indices = grid.index!;
    for (let i = 0; i < indices.count; i += 411) {
      const time = i / 6000;
      const vertices = [0, 1, 2].map(j => {
        const k = indices.getX(i + j);
        const x = position.getX(k), z = position.getZ(k);
        const p = vec3(x, position.getY(k), z);
        const scale = aSwell.getX(k);
        if (scale > .005) for (const w of SWELLS) {
          const dx = w.dx || aFlowDir.getX(k), dz = w.dz || aFlowDir.getY(k);
          const len = Math.hypot(dx, dz), freq = Math.PI * 2 / w.length;
          const phase = freq * ((x * dx + z * dz) / len - Math.sqrt(gravity / freq) * w.speed * (time + SWELL_EPOCH));
          const a = w.steep / freq * scale * waveGroup(x, z, time).amplitude * (w.dx ? 1 : .45 + .55 * aRiverMask.getX(k));
          p.x += dx / len * a * Math.cos(phase);
          p.y += a * Math.sin(phase);
          p.z += dz / len * a * Math.cos(phase);
        }
        return p;
      });
      const [a, b, c] = vertices;
      const point = (axis: 'x' | 'y' | 'z') => a[axis]*.71 + b[axis]*.18 + c[axis]*.11;
      if (Math.abs(point('y') - position.getY(0)) < .1) continue;
      const sample = surfaceAt(sim.terrain, point('x'), point('z'), time);
      expect(Math.abs(sample.height - point('y'))).toBeLessThan(.001);
      expect(Math.abs(vDot(vSub(a,b), sample.normal))).toBeLessThan(.002);
      checked++;
    }
  }
  expect(checked).toBeGreaterThan(180);
  rim.dispose();
  resources.forEach(r => r.dispose());
});

it.each(['sol_drifter','velvet_saucer','stardust'] as const)('changes %s contact half a swell apart without creating energy in the moving frame', tier => {
  function run(t: number) {
    const sim = pelagia(tier);
    sim.simTime = t;
    const p = sim.getPlayer()!;
    for (let i = 0; i < 250; i++) {
      const s = sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent' } });
      if (!s.recentWaterSplash) continue;
      const sea = surfaceAt(sim.terrain, p.pos.x, p.pos.z, sim.simTime);
      expect(p.pos.y).toBeCloseTo(sea.height + 2.8);
      expect(vDot(vSub(p.vel, sea.velocity), sea.normal)).toBeGreaterThanOrEqual(-1e-7);
      expect(p.flight?.medium).toBe('air');
      const rebound = { tick:i, rise:p.vel.y, lateral:p.vel.x };
      p.vel = vec3(1, -8, -72);
      const before = vLen(vSub(p.vel, sea.velocity));
      skim(p, sea, false, 1/120);
      expect(vLen(vSub(p.vel, sea.velocity))).toBeLessThanOrEqual(before);
      return rebound;
    }
    throw Error('missed contact');
  }
  const first = run(0), other = run(Math.PI / angularFrequency(SWELLS[0]));

  expect(Math.abs(first.tick - other.tick)).toBeGreaterThan(3);
  expect(Math.abs(first.rise - other.rise)).toBeGreaterThan(1);
});


it.each([0, Math.PI / angularFrequency(SWELLS[0])])('tracks the same waterline above and below 30 m at phase %f', time => {
  const sim = new FluidSimEngine(5678);
  const enc = region('twin_mirrors');
  sim.initWorld({ ...enc, expedition: true, encounterId: enc.id, spawns: [{
    name: 'Pilot', id: 'p', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    pos: vec3(350, enc.terrainConfig.waterLevel! + 33.5, 705), vel: vec3(2,-9,-77),
    upgrades: { governorStripped: false, harmonicCapacitor: false, vortexSculptor: false, counterRotatingRotor: false },
  }] });
  const p = sim.getPlayer()!;
  sim.simTime = time;
  let previous: number | undefined;
  for (let i = 0; i < 95; i++) {
    const s = sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent' } });
    const sea = surfaceAt(sim.terrain, p.pos.x, p.pos.z, sim.simTime);
    expect(s.playerAgl).toBeCloseTo(p.pos.y - sea.height, 6);
    if (previous !== undefined) expect(Math.abs(previous - s.playerAgl!)).toBeLessThan(.6);
    previous = s.playerAgl;
  }
});

it('redirection at a moving face costs speed and depends on the hull and command', () => {
  const ride = (tier: CraftTierId, yaw: number, flap: number) => {
    const sim = pelagia(tier, 350, 705);
    const p = sim.getPlayer()!;
    const sea = surfaceAt(sim.terrain, p.pos.x, p.pos.z, .3);
    p.controls.yaw = yaw;
    p.controls.signature = flap;
    const incoming = vLen(vSub(p.vel, sea.velocity));
    skim(p, sea, false, 1/120);
    const relative = vSub(p.vel, sea.velocity);
    expect(vLen(relative)).toBeLessThan(incoming);
    return { rise: vDot(relative, sea.normal), lateral: relative.x, speed: vLen(relative) };
  };
  const open = ride('sol_drifter',0,1), clean = ride('sol_drifter',0,0);
  expect(open.rise).toBeGreaterThan(clean.rise + 1);
  expect(open.speed).toBeLessThan(clean.speed);
  const port = ride('velvet_saucer',-1,0), starboard = ride('velvet_saucer',1,0);
  expect(port.speed).toBeCloseTo(starboard.speed, 8);
  expect(starboard.lateral - port.lateral).toBeGreaterThan(5);
});

it('gives ground effect and spray the same clearance over a tall swell', () => {
  const sim = pelagia('sol_drifter', 350, 705);
  const p = sim.getPlayer()!;
  let peak = 0;
  for (let step = 0; step < 115; step++) {
    const start = { ...p.pos };
    const signals = sim.step({ p: { ...createEmptyRawKeys(), throttleMode: 'persistent' } });
    const water = surfaceAt(sim.terrain, start.x, start.z, sim.simTime);
    peak = Math.max(peak, water.height - sim.terrain.waterHeightAt(start.x, start.z));
    expect(p.flowSample.terrainAgl).toBeCloseTo(start.y - water.height, 5);
    expect(signals.playerGroundEffect).toBeCloseTo(groundProximity(signals.playerAgl!, p.wingspan), 5);
  }
  expect(peak).toBeGreaterThan(2);
});

it('reuses a triangle only at identical wave time and keeps nearby intersections independent', () => {
  const field = pelagia().terrain;
  const x = 330, z = 710, t = 1.325;
  const here = surfaceAt(field, x, z, t);
  const before = structuredClone(here);
  const nearby = surfaceAt(field, x + 0.1, z + 0.1, t);
  const later = surfaceAt(field, x, z, t + 1 / 120);
  expect(here).toEqual(before);
  expect(nearby.height).not.toEqual(here.height);
  expect(later.velocity).not.toEqual(here.velocity);
  expect(surfaceAt(field, x, z, t)).toEqual(here);
  expect(surfaceAt(pelagia().terrain, x, z, t + 1 / 120)).toEqual(later);
});

it('keeps broadside impacts distinct from a shallow flapped skip on Sol', () => {
  const sim = pelagia();
  const p = sim.getPlayer()!;
  const sea = { ...surfaceAt(sim.terrain, p.pos.x, p.pos.z, 0), normal: vec3(0, 1, 0), velocity: vec3(0, 0, 0) };
  for (const flap of [0, 1]) {
    p.controls.signature = flap;
    for (const sink of [72, 78, 83]) {
      p.vel = vec3(0, -sink, -90);
      skim(p, sea, false, 1/120);
      expect(p.vel.y).toBeCloseTo(.35 * sink, 7);
      expect(p.vel.z).toBeCloseTo(-.96 * 90, 7);
    }
    p.vel = vec3(0, -14, -90);
    skim(p, sea, false, 1/120);
    expect(p.vel.y).toBeCloseTo((.42 + .21 * flap) * 14, 7);
  }
});
