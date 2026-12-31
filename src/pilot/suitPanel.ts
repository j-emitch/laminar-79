import { BufferGeometry, Float32BufferAttribute } from 'three';

/** Soft chamfer on the exposed face of a sewn patch or molded shell.
 * Inset the flat back into the underlying cloth. Dimensions are in metres.
 * A single eight-sided bevel works on small parts even in the near camera. */
export function suitPanel(
  width: number, height: number, depth: number, corner: number, bevel: number,
): BufferGeometry {
  const pos: number[] = [], uv: number[] = [], indices: number[] = [];
  const addRing = (inset: number, z: number) => {
    const x = width * .5 - inset, y = height * .5 - inset;
    const c = Math.min(x, y, Math.max(.0003, corner - .59 * inset));
    for (const [u, v] of [
      [x - c, y], [-x + c, y], [-x, y - c], [-x, -y + c],
      [-x + c, -y], [x - c, -y], [x, -y + c], [x, y - c],
    ]) {
      pos.push(u, v, z);
      uv.push(u / width + .5, v / height + .5);
    }
  };
  addRing(0, -depth * .5);
  addRing(0, depth * .5 - bevel);
  addRing(bevel, depth * .5);
  for (let j = 0; j <= 8; j += 8) {
    for (let i = 0; i < 8; i++) {
      const a = i + j, b = (i + 1) % 8 + j;
      indices.push(a, b, a + 8, a + 8, b, b + 8);
    }
  }
  for (let i = 1; i < 7; i++) indices.push(16, 16 + i, 17 + i, 0, i + 1, i);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}
