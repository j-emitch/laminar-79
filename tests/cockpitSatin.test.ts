import { afterEach, expect, it, vi } from 'vitest';
import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import { buildCockpitForTier } from '../src/cockpit/cockpitBuilder';
import { getCockpitPbrMaps } from '../src/cockpit/pbrTextures';

afterEach(() => vi.unstubAllGlobals());

it.each(['sol_drifter', 'velvet_saucer', 'stardust'] as const)('keeps the authored roughness across the %s controls', tier => {
  const gradient = () => ({ addColorStop() {} });
  const ctx = new Proxy({
    createLinearGradient: gradient, createRadialGradient: gradient,
    createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(4 * w * h) }; },
    measureText() { return { width: 8 }; },
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => {}) });
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  const cockpit = buildCockpitForTier(tier);
  const { roughnessMap } = getCockpitPbrMaps().brushedAluminum;
  let count = 0, decks = 0, fabric = 0;
  cockpit.root.traverse(node => {
    if (node instanceof Mesh && node.material instanceof MeshStandardMaterial) {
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
  expect(decks).toBe(1);
  expect(fabric).toBeGreaterThan(12);
  expect(count).toBeGreaterThan(10);
  cockpit.crt.texture.dispose();
});
