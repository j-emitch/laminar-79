import * as THREE from 'three';

// The two upper quadrants carry different forked broadleaf sprays. The
// lower two carry an entire coconut frond and one spruce bough. U runs
// along the wood in each tile. G carries coverage for Three's depth pass,
// R carries premultiplied light across individual leaves and darker wood.
let pixels: Uint8Array | undefined;
let resident: { texture: THREE.DataTexture; users: number } | undefined;

function branchPixels(): Uint8Array {
  const pixels = new Uint8Array(512 * 512 * 2);
  let seed = 0x81df0c0;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // Scan along the major axis. Splitting each blade at its midrib allows
  // a highlight on one side without a separate normal or colour texture.
  let left = 0, right = 256, top = 0, bottom = 256;
  function stroke(x: number, y: number, ex: number, ey: number, start: number, end: number,
    tone: number, blade = false): void {
    const dx = ex - x, dy = ey - y;
    const flip = Math.abs(dx) < Math.abs(dy);
    const a = flip ? y : x, b = flip ? x : y;
    const major = flip ? dy : dx, minor = flip ? dx : dy;
    if (Math.abs(major) < 0.1) return;
    const lo = Math.max(flip ? top : left, Math.floor(Math.min(a, a + major)));
    const hi = Math.min(flip ? bottom : right, Math.ceil(Math.max(a, a + major)));
    const scale = Math.sqrt(1 + minor * minor / (major * major));
    for (let u = lo; u < hi; u++) {
      const t = Math.min(1, Math.max(0, (u + 0.5 - a) / major));
      const v = b + minor * t;
      const radius = Math.max(0.54, scale * (blade ? start * 4 * t * (1 - t) : start + (end - start) * t));
      const begin = Math.max(flip ? left : top, Math.round(v - radius));
      const last = Math.min(flip ? right : bottom, Math.round(v + radius));
      const light = tone * (0.81 + t * 0.19);
      for (let j = begin; j < last; j++) {
        const i = 2 * (flip ? j + u * 512 : u + j * 512);
        pixels[i] = j < v ? light : light * 0.70;
        pixels[i + 1] = 255;
      }
    }
  }

  for (const offset of [0, 256]) {
    left = offset;
    right = offset + 256;
    const axis = (u: number) => 128 + (offset ? -1 : 1) * (u * 0.04 + 7 * Math.sin(u / 34));
    for (let i = 0; i < 9; i++) {
      const x = i * 24;
      stroke(left + x, axis(x), left + x + 24, axis(x + 24), 4.9 - 0.47 * i, 4.6 - 0.47 * i, 29);
    }
    for (let k = 0; k < 15; k++) {
      const x = 18 + k * 11.0 + random() * 6;
      const sign = k % 2 ? 1 : -1;
      const y = axis(x);
      const dx = (0.31 + 0.33 * random()) * (215 - x);
      const width = Math.min((x + dx) / 146, (256 - x - dx) / 110);
      const dy = 85 * width * sign * (0.58 + random() * 0.49);
      stroke(left + x, y, left + x + dx, y + dy, 2.2, 0.5, 31);
      for (let fork = 0; fork < 6; fork++) {
        const t = 0.21 + fork * 0.153;
        const bx = left + x + t * dx, by = y + dy * t;
        const fx = bx + 8 + random() * 16, fy = by + sign * (fork % 2 ? -1 : 1) * (8 + random() * 12);
        stroke(bx, by, fx, fy, 0.92, 0.45, 35);
        const light = 94 + random() * 85 + t * 54;
        for (let j = 0; j < 8; j++) {
          const leaf = j / 8;
          const lx = bx + leaf * (fx - bx), ly = by + leaf * (fy - by);
          const angle = (j % 2 ? 1 : -1) * (0.32 + random() * 1.89);
          const length = 10 + random() * 10;
          stroke(lx, ly, lx + length * Math.cos(angle), ly + length * Math.sin(angle),
            length * (0.14 + 0.14 * random()), 0, Math.min(255, light + 54 * (random() - 0.5)), true);
        }
      }
    }
  }

  left = 0; right = 256; top = 256; bottom = 512;
  stroke(0, 384, 252, 384, 10.8, 1.61, 140);
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 44; i++) {
      const x = 15.5 + 5.2 * i + 4.25 * random(), t = i / 44;
      const run = Math.min(252 - x, (1 + 22.5 * t + 18 * Math.sin(t * Math.PI)) * (0.73 + 0.49 * random()));
      const reach = Math.min(120, (42 - t * 24 + 102 * Math.sin(t * Math.PI)) * (0.45 + 0.66 * random()));
      const tone = 112 + 141 * random();
      const bend = 0.61 + 0.19 * random();
      const bx = x + 0.43 * run, by = 384 + sign * reach * bend;
      stroke(x, 384, bx, by, 1.85, 1.69, tone);
      stroke(bx, by, x + run, 384 + sign * reach, 1.60, 0.19, tone);
    }
  }

  left = 256; right = 512;
  stroke(256, 384, 507, 384, 4.3, 0.51, 33);
  for (let i = 0; i < 45; i++) {
    const x = 267 + i * 4.64, sign = i % 2 ? -1 : 1;
    const run = Math.min(495 - x, 23 + 41 * random());
    const width = Math.min((x + run - 256) / 133, (512 - x - run) / 123);
    const reach = sign * 92 * width * (0.57 + random() * 0.54);
    stroke(x, 384, x + run, 384 + reach, 1.3, 0.52, 42);
    const shade = 100 + 95 * random();
    for (let j = 0; j < 16; j++) {
      const t = 0.13 + j * 0.057;
      const bx = x + t * run, by = 384 + t * reach;
      const angle = (j % 2 ? -1 : 1) * random() * 1.5;
      stroke(bx, by, bx + 9 * Math.cos(angle), by + 17 * Math.sin(angle),
        1.61 + random() * 2.64, 0.36, shade + 58 * random());
    }
  }

  // Bark UVs sit at the solid corner of the atlas, including in shadows.
  for (let j = 0; j < 4; j++) pixels.fill(255, 1024 * j, 1024 * j + 8);
  return pixels;
}

function createAtlas(): THREE.DataTexture {
  pixels ??= branchPixels();
  const tex = new THREE.DataTexture(pixels, 512, 512, THREE.RGFormat);
  tex.name = 'Branch silhouettes';
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 2;
  tex.needsUpdate = true;
  return tex;
}

// A prepared forest may briefly coexist with the outgoing one. Keep a
// single GPU allocation until the last stand releases it. Reuse the small
// CPU pattern for subsequent visits, including a return from a bare world.
export function retainBranchAtlas() {
  const entry = resident ??= { texture: createAtlas(), users: 0 };
  entry.users++;
  let released = false;
  return {
    texture: entry.texture,
    dispose() {
      if (released) return;
      released = true;
      if (--entry.users === 0 && entry === resident) {
        entry.texture.dispose();
        resident = undefined;
      }
    },
  };
}

export function disposeBranchAtlas(): void {
  resident?.texture.dispose();
  resident = undefined;
  pixels = undefined;
}
