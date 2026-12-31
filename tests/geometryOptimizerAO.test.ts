import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  batchStaticSubtree,
  countSceneDrawables,
  mergeStaticGeometries,
} from '../src/perf/geometryOptimizer';

function makeTriangle(
  xOffset: number,
  options?: {
    indexed?: boolean;
    color?: number[];
    colorItemSize?: 3 | 4;
    colorUint8Normalized?: boolean;
    aAO?: number[];
    aCueState?: number[];
    cueItemSize?: 1 | 2 | 3 | 4;
    tangent?: number[];
  }
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(
      new Float32Array([
        xOffset, 0, 0,
        xOffset + 1, 0, 0,
        xOffset, 1, 0,
      ]),
      3
    )
  );
  geo.setAttribute(
    'normal',
    new THREE.BufferAttribute(
      new Float32Array([
        0, 0, 1,
        0, 0, 1,
        0, 0, 1,
      ]),
      3
    )
  );
  geo.setAttribute(
    'uv',
    new THREE.BufferAttribute(
      new Float32Array([
        0, 0,
        1, 0,
        0, 1,
      ]),
      2
    )
  );
  if (options?.indexed) {
    geo.setIndex([0, 1, 2]);
  }
  if (options?.color) {
    const size = options.colorItemSize ?? 3;
    if (options.colorUint8Normalized) {
      geo.setAttribute(
        'color',
        new THREE.BufferAttribute(new Uint8Array(options.color), size, true)
      );
    } else {
      geo.setAttribute(
        'color',
        new THREE.BufferAttribute(new Float32Array(options.color), size)
      );
    }
  }
  if (options?.aAO) {
    geo.setAttribute('aAO', new THREE.BufferAttribute(new Float32Array(options.aAO), 1));
  }
  if (options?.aCueState) {
    const size = options.cueItemSize ?? 1;
    geo.setAttribute(
      'aCueState',
      new THREE.BufferAttribute(new Float32Array(options.aCueState), size)
    );
  }
  if (options?.tangent) {
    geo.setAttribute('tangent', new THREE.BufferAttribute(new Float32Array(options.tangent), 4));
  }
  return geo;
}

describe('geometryOptimizer AO & Runner Vision attribute preservation', () => {
  it('keeps position/normal/uv-only output identical without adding optional attributes', () => {
    const a = makeTriangle(0, { indexed: true });
    const b = makeTriangle(2, { indexed: false });
    const merged = mergeStaticGeometries([a, b]);

    expect(merged.index).toBeNull();
    expect(merged.getAttribute('position').count).toBe(6);
    expect(merged.getAttribute('normal').count).toBe(6);
    expect(merged.getAttribute('uv').count).toBe(6);
    expect(merged.getAttribute('color')).toBeUndefined();
    expect(merged.getAttribute('aAO')).toBeUndefined();
    expect(merged.getAttribute('aCueState')).toBeUndefined();
    expect(merged.getAttribute('tangent')).toBeUndefined();

    a.dispose();
    b.dispose();
    merged.dispose();
  });

  it('retains color, aAO, aCueState, and tangent across indexed and non-indexed inputs with exact values', () => {
    const indexed = makeTriangle(0, {
      indexed: true,
      color: [
        0.2, 0.3, 0.4,
        0.5, 0.6, 0.7,
        0.8, 0.9, 1.0,
      ],
      aAO: [0.35, 0.65, 0.95],
      aCueState: [1.0, 2.0, 3.0],
      tangent: [
        1, 0, 0, 1,
        0, 1, 0, -1,
        0, 0, 1, 1,
      ],
    });
    const nonIndexed = makeTriangle(4, {
      indexed: false,
      color: [
        0.1, 0.2, 0.3,
        0.4, 0.5, 0.6,
        0.7, 0.8, 0.9,
      ],
      aAO: [0.25, 0.5, 0.75],
      aCueState: [0.0, 0.5, 1.5],
      tangent: [
        -1, 0, 0, -1,
        0, -1, 0, 1,
        0, 0, -1, -1,
      ],
    });

    const colorSnapshot = Array.from(indexed.getAttribute('color').array);
    const merged = mergeStaticGeometries([indexed, nonIndexed]);

    const color = merged.getAttribute('color');
    const ao = merged.getAttribute('aAO');
    const cue = merged.getAttribute('aCueState');
    const tangent = merged.getAttribute('tangent');

    expect(merged.getAttribute('position').count).toBe(6);
    expect(color.itemSize).toBe(3);
    expect(color.count).toBe(6);
    expect(ao.itemSize).toBe(1);
    expect(ao.count).toBe(6);
    expect(cue.itemSize).toBe(1);
    expect(cue.count).toBe(6);
    expect(tangent.itemSize).toBe(4);
    expect(tangent.count).toBe(6);

    const expectedColors = [
      0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0,
      0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9,
    ];
    for (let i = 0; i < expectedColors.length; i++) {
      expect(color.array[i]).toBeCloseTo(expectedColors[i], 6);
    }

    const expectedAO = [0.35, 0.65, 0.95, 0.25, 0.5, 0.75];
    for (let i = 0; i < expectedAO.length; i++) {
      expect(ao.array[i]).toBeCloseTo(expectedAO[i], 6);
    }

    const expectedCue = [1.0, 2.0, 3.0, 0.0, 0.5, 1.5];
    for (let i = 0; i < expectedCue.length; i++) {
      expect(cue.array[i]).toBeCloseTo(expectedCue[i], 6);
    }

    const expectedTangents = [
      1, 0, 0, 1,
      0, 1, 0, -1,
      0, 0, 1, 1,
      -1, 0, 0, -1,
      0, -1, 0, 1,
      0, 0, -1, -1,
    ];
    for (let i = 0; i < expectedTangents.length; i++) {
      expect(tangent.array[i]).toBeCloseTo(expectedTangents[i], 6);
    }

    // Input geometry remains unmutated.
    expect(Array.from(indexed.getAttribute('color').array)).toEqual(colorSnapshot);

    indexed.dispose();
    nonIndexed.dispose();
    merged.dispose();
  });

  it('fills mixed missing attributes with semantic defaults (1.0 AO/color, 0.0 cue, unit tangent) and sanitizes non-finite values', () => {
    const withAttrs = makeTriangle(0, {
      color: [
        0.4, Number.NaN, 0.6, 0.8,
        0.2, 0.3, 0.4, 1.0,
        0.9, 0.8, 0.7, Number.POSITIVE_INFINITY,
      ],
      colorItemSize: 4,
      aAO: [0.42, Number.NaN, 0.88],
      aCueState: [
        1.0, 0.25,
        Number.NaN, 0.75,
        2.0, 1.0,
      ],
      cueItemSize: 2,
      tangent: [
        0, 1, 0, -1,
        Number.NaN, 0, 1, 1,
        0, 0, 1, 1,
      ],
    });
    const plain = makeTriangle(3);
    const rgbUint8 = makeTriangle(6, {
      color: [
        255, 128, 0,
        0, 255, 64,
        128, 128, 128,
      ],
      colorUint8Normalized: true,
      aCueState: [3.0, 4.0, 5.0],
      cueItemSize: 1,
    });

    const merged = mergeStaticGeometries([withAttrs, plain, rgbUint8]);
    const color = merged.getAttribute('color');
    const ao = merged.getAttribute('aAO');
    const cue = merged.getAttribute('aCueState');
    const tangent = merged.getAttribute('tangent');

    expect(color.itemSize).toBe(4);
    expect(cue.itemSize).toBe(2);
    expect(merged.getAttribute('position').count).toBe(9);

    // Vertex 0: NaN green sanitized to 1.0; vertex 2: Inf alpha sanitized to 1.0.
    expect(color.getX(0)).toBeCloseTo(0.4, 6);
    expect(color.getY(0)).toBe(1);
    expect(color.getZ(0)).toBeCloseTo(0.6, 6);
    expect(color.getW(0)).toBeCloseTo(0.8, 6);
    expect(color.getW(2)).toBe(1);

    // Plain geometry (verts 3..5) defaults color RGBA to (1,1,1,1), aAO to 1.0, aCueState to (0,0), tangent to (1,0,0,1).
    for (let v = 3; v < 6; v++) {
      expect([color.getX(v), color.getY(v), color.getZ(v), color.getW(v)]).toEqual([1, 1, 1, 1]);
      expect(ao.getX(v)).toBe(1);
      expect([cue.getX(v), cue.getY(v)]).toEqual([0, 0]);
      expect([tangent.getX(v), tangent.getY(v), tangent.getZ(v), tangent.getW(v)]).toEqual([
        1, 0, 0, 1,
      ]);
    }

    // Sanitized scalar aAO and vec2 aCueState on withAttrs.
    expect(ao.getX(0)).toBeCloseTo(0.42, 6);
    expect(ao.getX(1)).toBe(1);
    expect(ao.getX(2)).toBeCloseTo(0.88, 6);
    expect(cue.getX(1)).toBe(0);
    expect(cue.getY(1)).toBeCloseTo(0.75, 6);

    // Sanitized NaN tangent at vertex 1 -> unit right-handed (1, 0, 0, 1).
    expect([tangent.getX(0), tangent.getY(0), tangent.getZ(0), tangent.getW(0)]).toEqual([
      0, 1, 0, -1,
    ]);
    expect([tangent.getX(1), tangent.getY(1), tangent.getZ(1), tangent.getW(1)]).toEqual([
      1, 0, 0, 1,
    ]);

    // Normalized Uint8 RGB geometry (verts 6..8) promotes to RGBA with alpha=1.0, scalar cue promotes to (x, 0).
    expect(color.getX(6)).toBeCloseTo(1, 5);
    expect(color.getY(6)).toBeCloseTo(128 / 255, 5);
    expect(color.getZ(6)).toBeCloseTo(0, 5);
    expect(color.getW(6)).toBe(1);
    expect(cue.getX(6)).toBeCloseTo(3, 6);
    expect(cue.getY(6)).toBe(0);
    expect(ao.getX(6)).toBe(1);

    withAttrs.dispose();
    plain.dispose();
    rgbUint8.dispose();
    merged.dispose();
  });

  it('ignores optional attributes residing solely on fully dropped invalid geometries', () => {
    const valid = makeTriangle(0);
    const invalid = new THREE.BufferGeometry();
    invalid.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([Number.NaN, 0, 0, 1, 0, 0, 0, 1, 0]), 3)
    );
    invalid.setAttribute('color', new THREE.BufferAttribute(new Float32Array(9).fill(0.5), 3));
    invalid.setAttribute('aAO', new THREE.BufferAttribute(new Float32Array([0.5, 0.5, 0.5]), 1));
    invalid.setAttribute('aCueState', new THREE.BufferAttribute(new Float32Array([1, 1, 1]), 1));
    invalid.setAttribute(
      'tangent',
      new THREE.BufferAttribute(new Float32Array([1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1]), 4)
    );

    const merged = mergeStaticGeometries([valid, invalid]);
    expect(merged.getAttribute('position').count).toBe(3);
    expect(merged.getAttribute('color')).toBeUndefined();
    expect(merged.getAttribute('aAO')).toBeUndefined();
    expect(merged.getAttribute('aCueState')).toBeUndefined();
    expect(merged.getAttribute('tangent')).toBeUndefined();

    valid.dispose();
    invalid.dispose();
    merged.dispose();
  });

  it('batchStaticSubtree skips vertexColors by default and merges AO-baked meshes to 1 draw call with preserveVertexColors: true', () => {
    const makeAOGroup = () => {
      const root = new THREE.Group();
      const mat = new THREE.MeshStandardMaterial({ vertexColors: true });
      const g1 = makeTriangle(0, {
        color: [0.3, 0.3, 0.3, 0.6, 0.6, 0.6, 0.9, 0.9, 0.9],
        aAO: [0.3, 0.6, 0.9],
        aCueState: [1, 1, 1],
        tangent: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
      });
      const g2 = makeTriangle(0, {
        indexed: true,
        color: [0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 0.2, 0.2, 0.2],
        aAO: [0.4, 0.7, 0.2],
        aCueState: [2, 2, 2],
        tangent: [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1],
      });
      const g3 = makeTriangle(0); // Uncolored sibling sharing the same material

      const m1 = new THREE.Mesh(g1, mat);
      const m2 = new THREE.Mesh(g2, mat);
      m2.position.set(5, 0, 0);
      const m3 = new THREE.Mesh(g3, mat);
      m3.position.set(10, 0, 0);
      root.add(m1, m2, m3);
      return { root, mat, geos: [g1, g2, g3] };
    };

    // Default backwards-compatible behavior: vertexColors meshes stay unmerged.
    const defaultCase = makeAOGroup();
    const defaultRes = batchStaticSubtree(defaultCase.root);
    expect(defaultRes.mergedCount).toBe(0);
    expect(defaultRes.createdMeshes).toHaveLength(0);
    expect(countSceneDrawables(defaultCase.root).meshes).toBe(3);

    // Opt-in preserveVertexColors: all 3 meshes collapse into 1 draw call retaining all attributes.
    const optInCase = makeAOGroup();
    const disposables = new Set<THREE.BufferGeometry>();
    const optInRes = batchStaticSubtree(optInCase.root, {
      preserveVertexColors: true,
      disposableGeometries: disposables,
    });
    expect(optInRes.mergedCount).toBe(3);
    expect(optInRes.createdMeshes).toHaveLength(1);
    expect(countSceneDrawables(optInCase.root).meshes).toBe(1);
    expect(disposables.size).toBe(1);

    const mergedGeo = optInRes.createdMeshes[0].geometry;
    expect(mergedGeo.getAttribute('position').count).toBe(9);
    expect(mergedGeo.getAttribute('color').count).toBe(9);
    expect(mergedGeo.getAttribute('aAO').count).toBe(9);
    expect(mergedGeo.getAttribute('aCueState').count).toBe(9);
    expect(mergedGeo.getAttribute('tangent').count).toBe(9);

    // First mesh AO & cue retained verbatim.
    expect(mergedGeo.getAttribute('aAO').getX(0)).toBeCloseTo(0.3, 6);
    expect(mergedGeo.getAttribute('aCueState').getX(0)).toBe(1);
    // Uncolored sibling (verts 6..8) receives neutral 1.0 color/aAO and 0.0 cue state.
    expect(mergedGeo.getAttribute('color').getX(6)).toBe(1);
    expect(mergedGeo.getAttribute('color').getY(6)).toBe(1);
    expect(mergedGeo.getAttribute('color').getZ(6)).toBe(1);
    expect(mergedGeo.getAttribute('aAO').getX(6)).toBe(1);
    expect(mergedGeo.getAttribute('aCueState').getX(6)).toBe(0);

    for (const g of defaultCase.geos) g.dispose();
    defaultCase.mat.dispose();
    for (const g of disposables) g.dispose();
    optInCase.mat.dispose();
  });

  it('batchStaticSubtree preserves scalar aAO under default options and flips tangent handedness on reflections', () => {
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    const g1 = makeTriangle(0, {
      aAO: [0.2, 0.5, 0.8],
      aCueState: [0, 1, 2],
      tangent: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
    });
    const g2 = makeTriangle(0, {
      indexed: true,
      aAO: [0.3, 0.6, 0.9],
      aCueState: [3, 4, 5],
      tangent: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
    });

    const m1 = new THREE.Mesh(g1, mat);
    const m2 = new THREE.Mesh(g2, mat);
    m2.scale.set(-1, 1, 1); // Reflection: det < 0 flips winding and tangent.w
    root.add(m1, m2);

    const res = batchStaticSubtree(root);
    expect(res.mergedCount).toBe(2);
    expect(res.createdMeshes).toHaveLength(1);

    const mergedGeo = res.createdMeshes[0].geometry;
    const ao = mergedGeo.getAttribute('aAO');
    const cue = mergedGeo.getAttribute('aCueState');
    const tangent = mergedGeo.getAttribute('tangent');

    expect(ao.getX(0)).toBeCloseTo(0.2, 6);
    expect(tangent.getW(0)).toBe(1);
    // Reflected indexed triangle swapped v1 <-> v2 and negated tangent.w.
    expect(ao.getX(3)).toBeCloseTo(0.3, 6);
    expect(ao.getX(4)).toBeCloseTo(0.9, 6);
    expect(ao.getX(5)).toBeCloseTo(0.6, 6);
    expect(cue.getX(4)).toBe(5);
    expect(cue.getX(5)).toBe(4);
    expect(tangent.getX(3)).toBeCloseTo(-1, 6);
    expect(tangent.getW(3)).toBe(-1);

    mergedGeo.dispose();
    mat.dispose();
  });

  it('prunes replaced source geometries from both Array and Set disposableGeometries while keeping merged output and untouched entries', () => {
    const mat = new THREE.MeshBasicMaterial();
    const untouchedGeo = makeTriangle(0, { indexed: false });
    const g1a = makeTriangle(1, { indexed: false });
    const g1b = makeTriangle(2, { indexed: false });
    const arrDisposable: THREE.BufferGeometry[] = [g1a, g1b, untouchedGeo];

    const rootArr = new THREE.Group();
    rootArr.add(new THREE.Mesh(g1a, mat), new THREE.Mesh(g1b, mat));
    const resArr = batchStaticSubtree(rootArr, { disposableGeometries: arrDisposable });
    expect(resArr.mergedCount).toBe(2);
    expect(resArr.createdMeshes).toHaveLength(1);
    expect(arrDisposable).not.toContain(g1a);
    expect(arrDisposable).not.toContain(g1b);
    expect(arrDisposable).toContain(untouchedGeo);
    expect(arrDisposable).toContain(resArr.createdMeshes[0].geometry);

    const g2a = makeTriangle(3, { indexed: false });
    const g2b = makeTriangle(4, { indexed: false });
    const setDisposable = new Set<THREE.BufferGeometry>([g2a, g2b, untouchedGeo]);

    const rootSet = new THREE.Group();
    rootSet.add(new THREE.Mesh(g2a, mat), new THREE.Mesh(g2b, mat));
    const resSet = batchStaticSubtree(rootSet, { disposableGeometries: setDisposable });
    expect(resSet.mergedCount).toBe(2);
    expect(resSet.createdMeshes).toHaveLength(1);
    expect(setDisposable.has(g2a)).toBe(false);
    expect(setDisposable.has(g2b)).toBe(false);
    expect(setDisposable.has(untouchedGeo)).toBe(true);
    expect(setDisposable.has(resSet.createdMeshes[0].geometry)).toBe(true);

    resArr.createdMeshes[0].geometry.dispose();
    resSet.createdMeshes[0].geometry.dispose();
    untouchedGeo.dispose();
    mat.dispose();
  });
});
