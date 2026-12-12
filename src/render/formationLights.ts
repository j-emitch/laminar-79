import { type BufferGeometry, type Group, Mesh, MeshBasicMaterial } from 'three';

/** Fixed port and starboard prisms. The disc spins independently, but
 * this pair stays on the airframe, showing true bank even at twilight.
 * The same meshes are visible in the mirror and out the window. */
export function attachFormationLights(hull: Group, prism: BufferGeometry): MeshBasicMaterial[] {
  return [-1, 1].map(side => {
    const lens = new MeshBasicMaterial({ color: side < 0 ? 0xff302c : 0x28ff8e, fog: false });
    const lamp = new Mesh(prism, lens);
    lamp.position.set(side * 5.85, 0.17, -2.35);
    lamp.scale.set(1.8, 1, 1.25);
    hull.add(lamp);
    return lens;
  });
}
