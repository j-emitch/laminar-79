import * as THREE from 'three';
import { RECORDER } from '../sim/recorder';

/** The orange data capsule hangs below a glass float. Three expanding
 * acoustic returns mark its magnetic capture radius inside the blue lane. */
export function recorderBuoy(root: THREE.Group, level: number) {
  const beacon = new THREE.Group();
  beacon.name = 'Chorus flight recorder';
  beacon.position.set(RECORDER.x, level - RECORDER.depth, RECORDER.z);
  beacon.visible = false;
  root.add(beacon);
  const orange = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, .24, .035) });
  const steel = new THREE.MeshBasicMaterial({ color: 0x241c36 });
  const stripe = new THREE.MeshBasicMaterial({ color: 0xffecb4 });
  const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 1.6, .42) });
  const pulses = [0, 1, 2].map(() => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.7, .7, .23), blending: THREE.AdditiveBlending,
      transparent: true, depthWrite: false,
    });
    const pulse = new THREE.Mesh(new THREE.TorusGeometry(1, .015, 5, 64), mat);
    beacon.add(pulse);
    return pulse;
  });
  function cylinder(radius: number, height: number, y: number, material: THREE.Material) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 12), material);
    mesh.position.y = y;
    beacon.add(mesh);
  }
  cylinder(.68, 2.3, 0, orange);
  cylinder(.35, .48, 1.28, lamp);
  for (const sign of [-1, 1]) {
    cylinder(.73, .17, sign * 1.05, steel);
    cylinder(.69, .23, sign * .71, stripe);
  }
  return {
    update(time: number, range: number, visible: boolean) {
      beacon.visible = visible && range < 155;
      if (!beacon.visible) return;
      beacon.rotation.z = .12 * Math.sin(2 * time);
      lamp.color.setRGB(2.2 + Math.sin(10 * time), 1.6, .4);
      pulses.forEach((pulse, i) => {
        const phase = (time * .55 + i / pulses.length) % 1;
        pulse.scale.setScalar(1 + phase * (RECORDER.radius - 1));
        pulse.material.opacity = (1 - phase * phase) * Math.min(.84, (155 - range) / 50);
      });
    },
    dispose() {
      for (const material of [orange, steel, stripe, lamp]) material.dispose();
      for (const pulse of pulses) pulse.material.dispose();
      // Depth scenery owns and disposes all child geometries.
    },
  };
}
