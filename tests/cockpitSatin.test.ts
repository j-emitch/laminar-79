import { afterEach, expect, it, vi } from 'vitest';
import { createDefaultDossier } from '../src/ai/dossier';
import { region } from '../src/campaign/expedition';
import { ChorusFlight } from '../src/sim/chorus';
import { FluidSimEngine } from '../src/sim/engine';
import { trimReach } from '../src/cockpit/trimReach';
import { createEmptyRawKeys } from '../src/sim/controlLaw';
import { BoxGeometry, CircleGeometry, CylinderGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Raycaster, SphereGeometry, Vector3 } from 'three';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { pressCrewSwitch } from '../src/cockpit/formationScope';
import { getCockpitPbrMaps } from '../src/cockpit/pbrTextures';

afterEach(() => vi.unstubAllGlobals());

function mockCanvas() {
  const lettering = new Map<string, string>();
  const gradient = () => ({ addColorStop() {} });
  const ctx = new Proxy({
    font: '',
    fillText(label: string) { lettering.set(label, this.font); },
    createLinearGradient: gradient, createRadialGradient: gradient,
    createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(4 * w * h) }; },
    measureText() { return { width: 8 }; },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  return lettering;
}

it('separates both Sol printed scales from the case and hands throughout each sweep', () => {
  mockCanvas();
  const cockpit = buildCockpitForTier('sol_drifter');
  let faces = 0, hands = 0;
  cockpit.root.updateMatrixWorld(true);
  cockpit.root.traverse(face => {
    if (!(face instanceof Mesh) || !(face.geometry instanceof CircleGeometry) ||
        !face.material.map || face.geometry.parameters.radius !== 0.066) return;
    faces++;
    const dial = face.parent!;
    const frame = dial.matrixWorld.clone().invert();
    const depth = (mesh: Mesh) => {
      const ink = mesh.geometry.getAttribute('position');
      const transform = frame.clone().multiply(mesh.matrixWorld);
      const point = new Vector3();
      let near = -Infinity, far = Infinity;
      for (let i = 0; i < ink.count; i++) {
        const z = point.fromBufferAttribute(ink, i).applyMatrix4(transform).z;
        near = Math.max(near, z);
        far = Math.min(far, z);
      }
      return { near, far };
    };
    const printed = depth(face);
    const casing = dial.children.find(item => item instanceof Mesh &&
      item.geometry instanceof CylinderGeometry && !item.geometry.parameters.openEnded &&
      item.geometry.parameters.radiusTop > face.geometry.parameters.radius);
    expect(casing).toBeInstanceOf(Mesh);
    // The rotated cylinder's closed cap can coincide with the dial
    // even with distinct mesh origins, causing per-sector flicker.
    expect(printed.far - depth(casing as Mesh).near).toBeGreaterThan(0.001);
    dial.traverse(blade => {
      if (!(blade instanceof Mesh) || !(blade.geometry instanceof BoxGeometry)) return;
      expect(depth(blade).far - printed.near).toBeGreaterThan(0.001);
      hands++;
    });
  });
  expect(faces).toBe(2);
  expect(hands).toBe(3);

  // A straight push lifts the inboard horn across the energy scale.
  // Sweep its real tip past the negative end stop from a seated eye.
  const pivot = cockpit.root.children.find(node => node.position.x === 0.305 &&
    node.position.y === -0.492)!;
  const eye = new Vector3(0, 0.06, 0.08);
  const toTick = new Vector3();
  let rays = 0;
  cockpit.root.traverse(face => {
    if (!(face instanceof Mesh) || !(face.geometry instanceof CircleGeometry) ||
        face.geometry.parameters.radius !== 0.066 || face.parent!.position.x <= 0) return;
    const angle = -130 * Math.PI / 180;
    const r = (256 * 0.44 - 35) / 128 * face.geometry.parameters.radius;
    for (const pitch of [-0.36, -0.27, -0.18, -0.09, 0, 0.18, 0.36]) {
      pivot.rotation.x = pitch;
      pivot.updateMatrixWorld(true);
      for (const x of [-0.008, 0, 0.008]) for (const y of [-0.005, 0.005]) {
        face.localToWorld(toTick.set(Math.sin(angle) * r + x, Math.cos(angle) * r + y, 0));
        const ray = new Raycaster(eye, toTick.sub(eye).normalize(), 0.08);
        expect(ray.intersectObject(pivot, true).length, 'energy −30 at pitch ' + pitch).toBe(0);
        rays++;
      }
    }
  });
  expect(rays).toBe(42);
  cockpit.crt.texture.dispose();
});

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('keeps the authored roughness across the %s controls', tier => {
  const lettering = mockCanvas();
  const cockpit = buildCockpitForTier(tier);
  if (tier === 'sol_drifter') {
    for (const word of ['IAS', 'KT', 'E m/s', '±16g', '+30', '-30']) {
      expect(lettering.get(word), word).toMatch(/^bold (26|28|31)px monospace$/);
    }
  }
  const { roughnessMap } = getCockpitPbrMaps().brushedAluminum;
  let count = 0, decks = 0, fabric = 0, radios = 0, skins = 0;
  cockpit.root.traverse(node => {
    if (node instanceof Mesh && node.material instanceof MeshStandardMaterial) {
      if (node.material.map === getCockpitPbrMaps().vhfRadioFaceplate.map) {
        expect(node.material.roughness).toBeGreaterThan(0.8);
        expect(node.material.metalness).toBeLessThan(0.1);
        radios++;
      }
      if (node.material.map === getCockpitPbrMaps().wingLivery.map) {
        if (tier === 'velvet_saucer') {
          expect(node.material.roughnessMap).toBeNull();
          expect(node.material.metalness).toBeLessThan(0.2);
          expect(node.material.roughness).toBeGreaterThan(0.75);
        } else {
          expect(node.material.roughness).toBe(1);
          expect(node.material.roughnessMap).toBeNull();
          expect(node.material.metalness).toBeLessThan(0.2);
        }
        skins++;
      }
      if (node.geometry instanceof BoxGeometry && node.geometry.parameters.width === 0.16 &&
          node.geometry.parameters.depth === 1.34) {
        expect(node.material.roughness).toBeGreaterThan(0.9);
        expect(node.material.metalness).toBeLessThan(0.1);
      }
      if (node.geometry instanceof BoxGeometry && node.geometry.parameters.width === 0.027 &&
          node.geometry.parameters.height === 0.003 && node.geometry.parameters.depth === 0.032) {
        expect(node.material.roughness).toBeGreaterThan(0.8);
      }
      if (node.geometry instanceof BoxGeometry && node.geometry.parameters.width > 1 &&
          node.geometry.parameters.depth > 0.35 && node.position.y < -0.4) {
        expect(node.material.metalness).toBeLessThan(0.2);
        decks++;
      }
      if (node.material.roughnessMap === getCockpitPbrMaps().silverLameFabric.roughnessMap) {
        expect(node.material.roughness).toBe(1);
        fabric++;
      }
    }
    if (node instanceof Mesh && node.material instanceof MeshStandardMaterial &&
        node.material.roughnessMap === roughnessMap) {
      expect(node.material.roughness).toBe(1);
      count++;
    }
  });
  expect(radios).toBe(1);
  if (tier === 'velvet_saucer') expect(skins).toBeGreaterThan(12);
  expect(decks).toBe(1);
  expect(fabric).toBeGreaterThan(12);
  expect(count).toBeGreaterThan(10);
  cockpit.crt.texture.dispose();
});

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('lets the seated pilot see the %s dorsal strips on both gloves in a slide', tier => {
  mockCanvas();
  const cockpit = buildCockpitForTier(tier);
  const sim = new FluidSimEngine(1979);
  const world = region('grand_harmonic');
  sim.initWorld({ ...world, encounterId: world.id, spawns: [{
    id: 'p', name: 'P', tier, isPlayer: true, autoTrim: true, upgrades: createDefaultDossier().upgrades,
    pos: world.playerSpawnPos, vel: world.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  const eye = new PerspectiveCamera(86, 16 / 9, 0.08, 6500);
  eye.position.set(0, 0.06, 0.08);
  eye.updateMatrixWorld();
  for (let i = 0; i < 53; i++) {
    const s = sim.step({ p: { ...createEmptyRawKeys(), signature: i >= 18, yawRight: i >= 18 } });
    cockpit.update(p, s, 1 / 120);
    if (i !== 17 && i !== 52) continue;
    cockpit.root.updateMatrixWorld(true);
    const strips: Mesh[] = [];
    const phosphor = new Vector3();
    let tube = 0;
    cockpit.root.traverse(node => {
      if (!(node instanceof Mesh) || node.material.map !== cockpit.crt.texture) return;
      tube++;
      // Verify projected width and height from a seated 720p eye. The
      // four corners of the scales and header must clear the dials,
      // visor, deck and grip when the controls are displaced.
      node.geometry.computeBoundingBox();
      const { min, max } = node.geometry.boundingBox!;
      let left = 1, right = -1, top = -1, bottom = 1;
      for (const x of [min.x, 0, max.x]) for (const y of [min.y, 0, max.y]) {
        node.localToWorld(phosphor.set(x * 0.95, y * 0.94, 0));
        const ray = new Raycaster(eye.position, phosphor.clone().sub(eye.position).normalize(), eye.near);
        const hit = ray.intersectObject(cockpit.root, true).find(h => h.object instanceof Mesh &&
          h.object.visible && h.object.material.depthWrite && h.object.material.opacity >= 0.9);
        expect(hit?.object === node, tier + ' CRT visibility ' + x + '/' + y + ' tick ' + i +
          ' hit ' + (hit?.object as Mesh)?.geometry?.type).toBe(true);
        phosphor.project(eye);
        left = Math.min(left, phosphor.x);
        right = Math.max(right, phosphor.x);
        top = Math.max(top, phosphor.y);
        bottom = Math.min(bottom, phosphor.y);
      }
      expect((right - left) * 640).toBeGreaterThan(190);
      expect((top - bottom) * 360).toBeGreaterThan(123);
    });
    expect(tube).toBe(1);
    cockpit.pilotRig.group.traverse(node => {
      if (node instanceof Mesh && node.geometry instanceof SphereGeometry &&
          node.geometry.parameters.radius === 0.0043) strips.push(node);
    });
    const visible = [0, 0];
    for (const part of strips) {
      const pos = part.getWorldPosition(new Vector3());
      const ray = new Raycaster(eye.position, pos.clone().sub(eye.position).normalize(), eye.near);
      const first = ray.intersectObject(cockpit.root, true).find(h => h.object instanceof Mesh &&
        h.object.visible && h.object.material.depthWrite && h.object.material.opacity >= 0.9);
      if (first?.object === part) visible[pos.x > 0 ? 1 : 0]++;
    }
    if (tier === 'sol_drifter') {
      // In the Sol a vertical horn can hide a flat, edge-on glove.
      // Require the dorsal pad to present real area to a seated eye,
      // with its raised seams in front of the grip and radio.
      const hand = strips.find(mesh => mesh.getWorldPosition(new Vector3()).x > 0)!.parent!;
      const rib = (x: number, z: number) => hand.localToWorld(new Vector3(x, 0.021, z));
      const pixel = (x: number, z: number) => rib(x, z).project(eye).multiply(new Vector3(640, 360, 0));
      const origin = pixel(-0.025, -0.045);
      const a = pixel(0.025, -0.045).sub(origin);
      const b = pixel(-0.025, -0.005).sub(origin);
      expect(a.cross(b).length()).toBeGreaterThan(850);
      for (const x of [-0.019, 0, 0.019]) {
        const ray = new Raycaster(eye.position, rib(x, -0.024).sub(eye.position).normalize(), eye.near);
        const hit = ray.intersectObject(cockpit.root, true).find(h => h.object instanceof Mesh &&
          h.object.visible && h.object.material.depthWrite && h.object.material.opacity >= 0.9);
        expect(hit?.object.parent === hand).toBe(true);
      }
      let checked = 0;
      cockpit.root.traverse(node => {
        if (!(node instanceof Mesh) || node.material.map !== getCockpitPbrMaps().vhfRadioFaceplate.map) return;
        // Top stencils for R/U remain readable above the controls.
        for (const x of [-0.032, 0.029]) {
          const pos = node.localToWorld(new Vector3(x, 0.025, 0));
          const ray = new Raycaster(eye.position, pos.sub(eye.position).normalize(), eye.near);
          const hit = ray.intersectObject(cockpit.root, true).find(h => h.object instanceof Mesh &&
            h.object.visible && h.object.material.depthWrite && h.object.material.opacity >= 0.9);
          expect(hit?.object === node, 'R/U at ' + x + ' tick ' + i).toBe(true);
        }
        // Active and standby digits, plus the channel suffix.
        for (const x of [-0.048, -0.026]) for (const y of [0.012, 0.001]) {
          const pos = node.localToWorld(new Vector3(x, y, 0));
          const ray = new Raycaster(eye.position, pos.sub(eye.position).normalize(), eye.near);
          const hit = ray.intersectObject(cockpit.root, true).find(h => h.object instanceof Mesh &&
            h.object.visible && h.object.material.depthWrite && h.object.material.opacity >= 0.9);
          expect(hit?.object === node, 'VHF at ' + x + '/' + y + ' tick ' + i).toBe(true);
          checked++;
        }
      });
      expect(checked).toBe(4);
    }
    expect(strips.length).toBe(8);
    expect(Math.min(...visible), tier + ' at tick ' + (i + 1) + ' left/right ' + visible).toBeGreaterThanOrEqual(3);
  }
  // Compare the same throttle setting with and without a radio key.
  // Project actual watch and glove geometry from the stock 720p seat.
  let signals = sim.step({});
  const pose = (key?: 'R' | 'U') => {
    if (key) pressCrewSwitch(p.flight!, signals.simTime - 0.12, key);
    cockpit.update(p, signals, 1 / 120);
    cockpit.root.updateMatrixWorld(true);
    const watch = new Vector3();
    const grip = new Vector3();
    cockpit.pilotRig.group.traverse(node => {
      if (!(node instanceof Mesh) || !(node.geometry instanceof BoxGeometry) ||
        node.geometry.parameters.width !== 0.027 || node.geometry.parameters.height !== 0.003) return;
      node.getWorldPosition(watch).project(eye).multiply(new Vector3(640, 360, 0));
      node.parent!.localToWorld(grip.set(0, 0, -0.045));
    });
    return { watch, grip };
  };
  const open = pose();
  const call = pose('R');
  const tail = pose('U');
  expect(call.grip.distanceTo(open.grip)).toBeLessThan(0.0002);
  expect(tail.grip.distanceTo(open.grip)).toBeLessThan(0.0002);
  expect(call.watch.distanceTo(tail.watch)).toBeGreaterThan(10);
  expect(open.watch.distanceTo(call.watch)).toBeGreaterThan(8);
  // With the thumb on the rocker, the other fingers remain on the
  // trim wheel through both directions of the same physical gesture.
  for (let t = 0; t < 22; t++) {
    signals = sim.step({ p: { ...createEmptyRawKeys(), trimReset: t === 0 } });
    trimReach(p, signals.simTime);
  }
  const winding = pose('R');
  const check = pose('U');
  expect(winding.grip.distanceTo(open.grip)).toBeGreaterThan(0.08);
  expect(winding.grip.distanceTo(check.grip)).toBeLessThan(0.0002);
  expect(winding.watch.distanceTo(check.watch)).toBeGreaterThan(10);
  cockpit.crt.texture.dispose();
});

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'moves the %s controls through the actual jet valve travel while the main lever stays put', tier => {
    mockCanvas();
    const cockpit = buildCockpitForTier(tier);
    const sim = new FluidSimEngine(1979);
    const world = region('roche_slingshot');
    sim.initWorld({ ...world, encounterId: world.id, spawns: [{
      id: 'p', name: 'P', tier, isPlayer: true, autoTrim: false, upgrades: createDefaultDossier().upgrades,
      pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    }] });
    const p = sim.getPlayer()!;
    const s = sim.step({});
    const feed = Object.assign(new ChorusFlight('practice', 'roche_slingshot'), {
      orbitJets: false, jetFlow: { x: 0, y: 0, z: 0 },
    });
    p.flight!.chorus = feed;
    const lever = p.controls.throttleLever;
    let leftColor = 0;
    const measure = (x: number, y: number, z: number) => {
      feed.jetFlow = { x, y, z };
      cockpit.update(p, s, 1 / 120);
      cockpit.root.updateMatrixWorld(true);
      const hands = [new Vector3(), new Vector3()];
      // Measure the two dorsal strips in cockpit space.
      cockpit.pilotRig.group.traverse(node => {
        if (!(node instanceof Mesh) || !(node.geometry instanceof SphereGeometry) ||
            node.geometry.parameters.radius !== 0.0043) return;
        const point = node.getWorldPosition(new Vector3());
        hands[point.x > 0 ? 1 : 0].addScaledVector(point, 1 / 4);
        if (point.x < 0) leftColor = node.material.emissive.getHex();
      });
      expect(p.controls.throttleLever).toBe(lever);
      return hands;
    };
    const drive = measure(0, 0, 0);
    feed.orbitJets = true;
    const centre = measure(0, 0, 0);
    const press = measure(0, 0, 1);
    const counter = measure(0, 0, -0.05);
    const reverse = measure(0, 0, -1);
    expect(press[0].z).toBeLessThan(centre[0].z - 0.035);
    expect(reverse[0].z).toBeGreaterThan(centre[0].z + 0.035);
    expect(counter[0].z).toBeGreaterThan(centre[0].z);
    expect(counter[0].z - centre[0].z).toBeLessThan(0.007);
    const up = measure(0, 1, 0);
    const down = measure(0, -1, 0);
    expect(up[1].distanceTo(down[1])).toBeGreaterThan(0.062);
    const right = measure(1, 0, 0);
    const left = measure(-1, 0, 0);
    expect(Math.max(left[0].distanceTo(right[0]), left[1].distanceTo(right[1]))).toBeGreaterThan(0.04);
    // A stale producer value after release must not hold the hand away from the drive.
    feed.orbitJets = false;
    expect(measure(0, 0, 1)[0].distanceTo(drive[0])).toBeLessThan(0.002);
    feed.orbitJets = true;
    pressCrewSwitch(p.flight!, s.simTime - 0.1, 'R');
    measure(0, 0, 1);
    expect(leftColor).toBe(0x5affae);
    pressCrewSwitch(p.flight!, s.simTime - 0.1, 'U');
    measure(0, 0, -1);
    expect(leftColor).toBe(0xff9140);
    measure(0, 0, 0);
    expect(leftColor).toBe(0x62acff);
    cockpit.crt.texture.dispose();
  },
);

it('reports the selected overhead detents on the glass and only refreshes a changed switch', () => {
  const labels = mockCanvas();
  const cockpit = buildCockpitForTier('sol_drifter');
  const sim = new FluidSimEngine(1979);
  const world = region('grand_harmonic');
  sim.initWorld({ ...world, encounterId: world.id, spawns: [{
    id: 'p', name: 'P', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    upgrades: createDefaultDossier().upgrades, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  const s = sim.step({});
  for (const law of ['SAS', 'DIRECT', 'TRIM_HOLD'] as const) {
    p.controls.flightLaw = law;
    p.controls.antiIceEnabled = law !== 'SAS';
    labels.clear();
    cockpit.update(p, s, 1 / 120);
    const status = law === 'TRIM_HOLD' ? 'HOLD' : law === 'SAS' ? 'SAS' : 'DIR';
    for (const legend of ['ICE [I]', 'LAW [H]', law === 'SAS' ? 'OFF' : '−8%', status]) {
      expect(labels.get(legend)).toBe('bold 28px monospace');
    }
    labels.clear();
    cockpit.update(p, s, 1 / 120);
    expect(labels.has('ICE [I]')).toBe(false);
  }
  cockpit.crt.texture.dispose();
});

it('starts a newly seated pilot with fresh gloves but carries strain through an ordinary unload', () => {
  mockCanvas();
  const cockpit = buildCockpitForTier('sol_drifter');
  const world = region('grand_harmonic');
  const sim = new FluidSimEngine(1979);
  const launch = () => {
    sim.initWorld({ ...world, encounterId: world.id, spawns: [{
      id: 'p', name: 'P', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
      upgrades: createDefaultDossier().upgrades, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    }] });
    const p = sim.getPlayer()!;
    const s = sim.step({});
    return { p, s };
  };
  const lamps = () => {
    const colors: number[] = [];
    cockpit.pilotRig.group.traverse(node => {
      if (node instanceof Mesh && node.geometry instanceof SphereGeometry &&
          node.geometry.parameters.radius === 0.0043) colors.push(node.material.emissive.getHex());
    });
    return colors;
  };
  const { p, s } = launch();
  const frame = (g: number) => {
    p.flight!.hullG = p.flight!.pilotG = g;
    cockpit.update(p, s, 1 / 120);
    return lamps();
  };
  const idle = frame(1.28);
  expect(idle).toEqual(Array(8).fill(0x00d8ec));
  for (let tick = 0; tick < 69; tick++) frame(5.68);
  expect(frame(1.28)).toEqual(Array(8).fill(0xf0be4d));
  p.controls = { ...p.controls };
  expect(frame(1.28)).toEqual(idle);
  for (let tick = 0; tick < 69; tick++) frame(5.68);
  const fresh = launch();
  cockpit.update(fresh.p, fresh.s, 1 / 120);
  expect(lamps()).toEqual(idle);
  cockpit.crt.texture.dispose();
});

it('shows the same one-tick auto trim at any cadence and releases the wheel on retry', () => {
  mockCanvas();
  const cockpit = buildCockpitForTier('sol_drifter');
  const world = region('grand_harmonic');
  const sim = new FluidSimEngine(1979);
  sim.initWorld({ ...world, encounterId: world.id, spawns: [{
    id: 'p', name: 'P', tier: 'sol_drifter', isPlayer: true, autoTrim: true,
    upgrades: createDefaultDossier().upgrades, pos: world.playerSpawnPos, vel: world.playerSpawnVel,
  }] });
  const p = sim.getPlayer()!;
  const rest = { ...p.controls };
  const watch = () => {
    cockpit.root.updateMatrixWorld(true);
    const pos = new Vector3();
    cockpit.pilotRig.group.traverse(node => {
      if (node instanceof Mesh && node.geometry instanceof BoxGeometry &&
          node.geometry.parameters.width === 0.027 && node.geometry.parameters.height === 0.003)
        node.getWorldPosition(pos);
    });
    return pos;
  };
  for (const step of [1, 2, 3, 4, 6, 12]) {
    p.controls = { ...rest };
    cockpit.update(p, sim.step({}), 1 / 120);
    const start = watch();
    for (let i = 1; i <= 12; i++) {
      const s = sim.step({ p: { ...createEmptyRawKeys(), trimReset: i === 1 } });
      trimReach(p, s.simTime);
      if (i % step === 0) cockpit.update(p, s, Math.min(0.05, step / 120));
    }
    expect(trimReach(p, sim.simTime)?.amount).toBeCloseTo(1 - Math.exp(-0.1 / 0.048), 9);
    expect(watch().x - start.x).toBeGreaterThan(0.07);
    // The aircraft and its clock persist through a local Y retry.
    p.controls = { ...rest };
    cockpit.update(p, sim.step({}), 1 / 120);
    expect(trimReach(p, sim.simTime)).toBeUndefined();
    expect(Math.abs(watch().x - start.x)).toBeLessThan(0.003);
  }
  const wheel = sim.step({ p: { ...createEmptyRawKeys(), trimUp: true } });
  const held = trimReach(p, wheel.simTime)!.amount;
  expect(held).toBeGreaterThan(0);
  const released = trimReach(p, sim.step({}).simTime)!;
  expect(released.amount).toBeLessThan(held);
  p.aero.glocActive = true;
  expect(trimReach(p, sim.simTime)).toBeUndefined();
  cockpit.crt.texture.dispose();
});

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)(
  'keeps the %s reserve LEDs nonsingular as the watch empties and refills', tier => {
    mockCanvas();
    const cockpit = buildCockpitForTier(tier);
    const sim = new FluidSimEngine(1979);
    const world = region('grand_harmonic');
    sim.initWorld({ ...world, encounterId: world.id, spawns: [{
      id: 'player', name: 'Pilot', isPlayer: true, tier, upgrades: createDefaultDossier().upgrades,
      pos: world.playerSpawnPos, vel: world.playerSpawnVel,
    }] });
    const p = sim.getPlayer()!;
    const s = sim.step({});
    const bars: Mesh[] = [];
    cockpit.pilotRig.group.traverse(part => {
      if (part instanceof Mesh && part.geometry instanceof BoxGeometry &&
          part.geometry.parameters.height === 0.0028 && part.geometry.parameters.width === 0.02) bars.push(part);
    });
    expect(bars).toHaveLength(3);
    for (const reserve of [1, 2 / 3, 0.47, 1 / 3, 0, 0.01, 0.59, 0.8, 1]) {
      p.flight!.reserve = reserve;
      cockpit.update(p, s, 1 / 120);
      cockpit.root.updateMatrixWorld(true);
      // A zero determinant destroys the normal matrix. A single invalid
      // HDR texel can then poison most of a frame through the bloom mips.
      for (const [i, bar] of bars.entries()) {
        expect(bar.matrixWorld.determinant(), 'reserve ' + reserve + ' bar ' + i).toBeGreaterThan(0);
        const width = Math.min(1, Math.max(0, reserve * 3 - i));
        expect(bar.visible).toBe(width > 0);
        if (bar.visible) expect(bar.scale.x).toBeCloseTo(width, 10);
      }
    }
    cockpit.crt.texture.dispose();
  }
);
