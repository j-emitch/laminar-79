import * as THREE from 'three';

export interface PbrMaterialMaps {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
}

export interface LampTexturePair {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export type CwpLampKey =
  | 'terrain'
  | 'stall'
  | 'ice'
  | 'overG'
  | 'shear'
  | 'gndEff'
  | 'spray'
  | 'venturi'
  | 'ridge'
  | 'sling';

export interface EngravedPlacardSpec {
  title: string;
  subtext?: string;
  accentHex?: string;
  width?: number;
  height?: number;
  borderTint?: string;
  seed?: number;
}

export type InstrumentPlacardKey =
  | 'ias'
  | 'energy'
  | 'aoa'
  | 'blc'
  | 'karman'
  | 'sasLaw'
  | 'coandaHalo'
  | 'rotorTach'
  | 'drift'
  | 'mhdFlux'
  | 'sculptor'
  | 'shockCone'
  | 'hydrofoil'
  | 'blcManifold'
  | 'karmanBar'
  | 'chronosBadge';

export interface CockpitPbrLibrary {
  brushedAluminum: PbrMaterialMaps;
  stitchedLeather: PbrMaterialMaps;
  walnutVeneer: PbrMaterialMaps;
  silverLameFabric: PbrMaterialMaps;
  knurledGrip: PbrMaterialMaps;
  rubberGasket: PbrMaterialMaps;
  wingLivery: PbrMaterialMaps;
  leftConsoleLegend: THREE.CanvasTexture;
  rightConsoleLegend: THREE.CanvasTexture;
  dashDataPlate: THREE.CanvasTexture;
  compassDeviationCard: THREE.CanvasTexture;
  pitchTrimPlacard: THREE.CanvasTexture;
  cwpLamps: Record<CwpLampKey, LampTexturePair>;
  vhfRadioFaceplate: LampTexturePair;
  vhfRxLamp: LampTexturePair;
  leftControlRailPlacard: THREE.CanvasTexture;
  rightControlRailPlacard: THREE.CanvasTexture;
  placardRoughnessMap: THREE.CanvasTexture;
  engravedPlacards: Record<InstrumentPlacardKey, THREE.CanvasTexture>;
}

let cachedLibrary: CockpitPbrLibrary | null = null;
const cachedEngravedPlacards = new Map<string, THREE.CanvasTexture>();

/** Fast deterministic PRNG (Mulberry32) for repeatable procedural grain. */
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeCanvas(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return { canvas, ctx: canvas.getContext('2d') };
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 1. Anisotropic Brushed Aerospace Aluminum
 * Fine horizontal hairline brushing, machined panel seam grooves, subtle bevel highlights,
 * and countersunk flush rivets along panel borders.
 */
function buildBrushedAluminum(): PbrMaterialMaps {
  const size = 512;
  const rand = makeRng(197901);

  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    // Base metallic slate-silver tone (disciplined mid-value to stay strictly below bloom blowout)
    aCtx.fillStyle = '#9aa4b4';
    aCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = '#686868'; // ~0.41 brushed satin base roughness
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    // Subtle anisotropic tonal bands
    for (let y = 0; y < size; y += 2) {
      const band = Math.sin(y * 0.045) * 6 + (rand() - 0.5) * 9;
      const vA = Math.max(122, Math.min(182, Math.round(154 + band)));
      aCtx.fillStyle = `rgb(${vA - 4}, ${vA}, ${vA + 8})`;
      aCtx.fillRect(0, y, size, 2);

      const vR = Math.max(82, Math.min(138, Math.round(106 - band * 1.4)));
      rCtx.fillStyle = `rgb(${vR}, ${vR}, ${vR})`;
      rCtx.fillRect(0, y, size, 2);
    }

    // Fine horizontal brushed hairline scratches
    for (let i = 0; i < 2400; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const len = 26 + rand() * 110;
      const bright = rand() > 0.48;

      aCtx.fillStyle = bright ? 'rgba(235, 242, 255, 0.09)' : 'rgba(42, 50, 68, 0.11)';
      aCtx.fillRect(x, y, len, 1);

      rCtx.fillStyle = bright ? 'rgba(35, 35, 35, 0.22)' : 'rgba(130, 130, 130, 0.22)';
      rCtx.fillRect(x, y, len, 1);

      bCtx.fillStyle = bright ? 'rgba(168, 168, 168, 0.22)' : 'rgba(92, 92, 92, 0.22)';
      bCtx.fillRect(x, y, len, 1);
    }

    // Machined aerospace panel seam lines (horizontal at y = 256, vertical at x = 256)
    const drawSeamH = (sy: number) => {
      aCtx.fillStyle = 'rgba(28, 34, 48, 0.72)';
      aCtx.fillRect(0, sy - 1, size, 2);
      aCtx.fillStyle = 'rgba(228, 236, 250, 0.28)';
      aCtx.fillRect(0, sy + 1, size, 1.5);

      rCtx.fillStyle = 'rgb(165, 165, 165)';
      rCtx.fillRect(0, sy - 1, size, 3);

      bCtx.fillStyle = 'rgb(30, 30, 30)';
      bCtx.fillRect(0, sy - 1, size, 2);
      bCtx.fillStyle = 'rgb(172, 172, 172)';
      bCtx.fillRect(0, sy + 1, size, 1);
    };
    const drawSeamV = (sx: number) => {
      aCtx.fillStyle = 'rgba(28, 34, 48, 0.65)';
      aCtx.fillRect(sx - 1, 0, 2, size);
      aCtx.fillStyle = 'rgba(228, 236, 250, 0.24)';
      aCtx.fillRect(sx + 1, 0, 1.5, size);

      rCtx.fillStyle = 'rgb(165, 165, 165)';
      rCtx.fillRect(sx - 1, 0, 3, size);

      bCtx.fillStyle = 'rgb(30, 30, 30)';
      bCtx.fillRect(sx - 1, 0, 2, size);
      bCtx.fillStyle = 'rgb(172, 172, 172)';
      bCtx.fillRect(sx + 1, 0, 1, size);
    };
    drawSeamH(256);
    drawSeamV(256);

    // Countersunk flush aerospace rivets flanking seams
    const drawRivet = (rx: number, ry: number) => {
      // Albedo: dark countersunk ring + machined rivet head
      aCtx.fillStyle = 'rgba(34, 40, 56, 0.72)';
      aCtx.beginPath();
      aCtx.arc(rx, ry, 4.4, 0, Math.PI * 2);
      aCtx.fill();

      aCtx.fillStyle = '#bcc5d4';
      aCtx.beginPath();
      aCtx.arc(rx, ry, 3.1, 0, Math.PI * 2);
      aCtx.fill();

      // Tiny recessed cross-slot
      aCtx.strokeStyle = 'rgba(36, 42, 56, 0.55)';
      aCtx.lineWidth = 0.9;
      aCtx.beginPath();
      aCtx.moveTo(rx - 1.8, ry);
      aCtx.lineTo(rx + 1.8, ry);
      aCtx.stroke();

      // Roughness: matte ring, smooth cap
      rCtx.fillStyle = 'rgb(155, 155, 155)';
      rCtx.beginPath();
      rCtx.arc(rx, ry, 4.4, 0, Math.PI * 2);
      rCtx.fill();
      rCtx.fillStyle = 'rgb(64, 64, 64)';
      rCtx.beginPath();
      rCtx.arc(rx, ry, 2.8, 0, Math.PI * 2);
      rCtx.fill();

      // Bump: recessed countersunk groove + flush domed head
      bCtx.fillStyle = 'rgb(42, 42, 42)';
      bCtx.beginPath();
      bCtx.arc(rx, ry, 4.5, 0, Math.PI * 2);
      bCtx.fill();
      bCtx.fillStyle = 'rgb(142, 142, 142)';
      bCtx.beginPath();
      bCtx.arc(rx, ry, 2.9, 0, Math.PI * 2);
      bCtx.fill();
    };

    for (let step = 28; step < size; step += 56) {
      if (Math.abs(step - 256) < 20) continue;
      drawRivet(step, 240);
      drawRivet(step, 272);
      drawRivet(240, step);
      drawRivet(272, step);
    }
  }

  return {
    map: finalizeTexture(alb.canvas, true, 2, 2),
    roughnessMap: finalizeTexture(rgh.canvas, false, 2, 2),
    bumpMap: finalizeTexture(bmp.canvas, false, 2, 2),
  };
}

/**
 * 2. Stitched 1979 Padded Leather / Suede Glare-Shield
 * Rich micro-pebble grain + subtle padding sheen + double-stitched edge seam.
 */
function buildStitchedLeather(): PbrMaterialMaps {
  const size = 512;
  const rand = makeRng(197902);

  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    // Deep dark retro-79 padded slate-charcoal leather base
    aCtx.fillStyle = '#252132';
    aCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = '#b4b4b4'; // ~0.70 matte leather
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#707070';
    bCtx.fillRect(0, 0, size, size);

    // Micro-pebble leather grain (thousands of soft overlapping organic cells)
    for (let i = 0; i < 6200; i++) {
      const px = rand() * size;
      const py = rand() * size;
      const rad = 1.6 + rand() * 3.4;
      const shade = rand();

      // Subtle pore groove around pebble
      bCtx.fillStyle = 'rgba(42, 42, 42, 0.45)';
      bCtx.beginPath();
      bCtx.arc(px + 0.7, py + 0.7, rad + 0.6, 0, Math.PI * 2);
      bCtx.fill();

      // Raised pebble dome
      const bVal = Math.round(138 + shade * 68);
      bCtx.fillStyle = `rgba(${bVal}, ${bVal}, ${bVal}, 0.65)`;
      bCtx.beginPath();
      bCtx.arc(px, py, rad, 0, Math.PI * 2);
      bCtx.fill();

      const aBase = Math.round(33 + shade * 18);
      aCtx.fillStyle = `rgba(${aBase + 4}, ${aBase}, ${aBase + 16}, 0.55)`;
      aCtx.beginPath();
      aCtx.arc(px, py, rad, 0, Math.PI * 2);
      aCtx.fill();

      // Pebble tops slightly less rough than creases
      const rVal = Math.round(148 + (1 - shade) * 58);
      rCtx.fillStyle = `rgba(${rVal}, ${rVal}, ${rVal}, 0.5)`;
      rCtx.beginPath();
      rCtx.arc(px, py, rad, 0, Math.PI * 2);
      rCtx.fill();
    }

    // Subtle padded leather seam fold + aerospace edge double-stitch line
    const stitchYs = [36, size - 36];
    for (const sy of stitchYs) {
      // Fold crease between double stitch
      aCtx.fillStyle = 'rgba(10, 8, 18, 0.65)';
      aCtx.fillRect(0, sy - 1, size, 2.5);
      bCtx.fillStyle = 'rgb(28, 28, 28)';
      bCtx.fillRect(0, sy - 1.5, size, 3);
      rCtx.fillStyle = 'rgb(220, 220, 220)';
      rCtx.fillRect(0, sy - 1.5, size, 3);

      for (const offset of [-10, 10]) {
        const yLine = sy + offset;
        for (let sx = 6; sx < size; sx += 16) {
          // Stitch needle puncture shadow
          aCtx.fillStyle = 'rgba(8, 6, 14, 0.75)';
          aCtx.fillRect(sx - 1.5, yLine - 1.2, 2.5, 2.4);
          aCtx.fillRect(sx + 8.5, yLine - 1.2, 2.5, 2.4);

          // Warm saddle-amber/silver thread dash
          aCtx.fillStyle = '#a8967c';
          aCtx.fillRect(sx, yLine - 1.1, 9, 2.2);

          rCtx.fillStyle = 'rgb(205, 205, 205)';
          rCtx.fillRect(sx, yLine - 1.2, 9, 2.4);

          bCtx.fillStyle = 'rgb(235, 235, 235)';
          bCtx.fillRect(sx, yLine - 1.2, 9, 2.4);
        }
      }
    }
  }

  return {
    map: finalizeTexture(alb.canvas, true, 2, 1),
    roughnessMap: finalizeTexture(rgh.canvas, false, 2, 1),
    bumpMap: finalizeTexture(bmp.canvas, false, 2, 1),
  };
}

/**
 * 3. Rich Polished Walnut Veneer
 * Warm 1979 dark walnut heartwood grain with organic flowing rings & fine pore bump.
 */
function buildWalnutVeneer(): PbrMaterialMaps {
  const size = 512;
  const rand = makeRng(197903);

  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const bImg = bCtx.createImageData(size, size);

    const aData = aImg.data;
    const rData = rImg.data;
    const bData = bImg.data;

    for (let y = 0; y < size; y++) {
      const ny = (y / size) * Math.PI * 2;
      for (let x = 0; x < size; x++) {
        const nx = (x / size) * Math.PI * 2;
        // Seamless organic wood grain cathedral turbulence
        const warp =
          Math.sin(nx * 1.0 + Math.sin(ny * 2.0) * 0.65) * 0.75 +
          Math.sin(nx * 2.0 - ny * 1.0) * 0.35 +
          Math.cos(nx * 3.0 + ny * 2.0) * 0.18;
        const ringCoord = y * 0.085 + warp * 5.2;
        const ring = 0.5 + 0.5 * Math.sin(ringCoord * 2.4 + Math.sin(ringCoord * 0.8) * 1.1);
        const fineGrain = 0.5 + 0.5 * Math.sin(y * 0.85 + Math.sin(nx * 4.0) * 1.8);
        const grain = ring * 0.72 + fineGrain * 0.28;

        // Warm deep walnut heartwood palette (#3b1a0c .. #7e4422)
        const r = Math.round(54 + grain * 74);
        const g = Math.round(24 + grain * 42);
        const b = Math.round(12 + grain * 21);

        const idx = (y * size + x) * 4;
        aData[idx] = r;
        aData[idx + 1] = g;
        aData[idx + 2] = b;
        aData[idx + 3] = 255;

        // Lacquered satin polish (0.28..0.44)
        const rv = Math.round(74 + (1 - grain) * 42);
        rData[idx] = rv;
        rData[idx + 1] = rv;
        rData[idx + 2] = rv;
        rData[idx + 3] = 255;

        const bv = Math.round(108 + grain * 44);
        bData[idx] = bv;
        bData[idx + 1] = bv;
        bData[idx + 2] = bv;
        bData[idx + 3] = 255;
      }
    }

    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    bCtx.putImageData(bImg, 0, 0);

    // Fine dark wood vessel pores running horizontally along the grain
    for (let i = 0; i < 1600; i++) {
      const px = rand() * size;
      const py = rand() * size;
      const plen = 8 + rand() * 34;
      aCtx.fillStyle = 'rgba(22, 8, 3, 0.36)';
      aCtx.fillRect(px, py, plen, 1.1);
      rCtx.fillStyle = 'rgba(160, 160, 160, 0.45)';
      rCtx.fillRect(px, py, plen, 1.1);
      bCtx.fillStyle = 'rgba(55, 55, 55, 0.5)';
      bCtx.fillRect(px, py, plen, 1.1);
    }
  }

  return {
    map: finalizeTexture(alb.canvas, true, 2, 1),
    roughnessMap: finalizeTexture(rgh.canvas, false, 2, 1),
    bumpMap: finalizeTexture(bmp.canvas, false, 2, 1),
  };
}

/**
 * 4. Woven Metallic Silver-Lamé Flight Suit Fabric
 * Diagonal metallic twill micro-weave + stitched structural seam ribs.
 */
function buildSilverLameFabric(): PbrMaterialMaps {
  const size = 256;
  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const bImg = bCtx.createImageData(size, size);

    const aData = aImg.data;
    const rData = rImg.data;
    const bData = bImg.data;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        // 2/2 diagonal twill micro-weave pattern
        const diag = (x + y) % 8;
        const warp = Math.sin((x / 4) * Math.PI * 2) * 0.5 + 0.5;
        const weft = Math.sin((y / 4) * Math.PI * 2) * 0.5 + 0.5;
        const twill = diag < 4 ? 0.65 + warp * 0.35 : 0.25 + weft * 0.45;
        const shimmer = 0.5 + 0.5 * Math.sin((x - y) * 0.35);

        // Metallic cool silver-blue lamé threads (kept well under bloom ceiling)
        const base = 112 + twill * 58 + shimmer * 14;
        const idx = (y * size + x) * 4;
        aData[idx] = Math.round(base * 0.92);
        aData[idx + 1] = Math.round(base * 0.98);
        aData[idx + 2] = Math.min(215, Math.round(base * 1.12));
        aData[idx + 3] = 255;

        // Thread highlights satin (0.35), weave valleys matte-satin (0.56) -> zero white bloom blowout
        const rv = Math.round(146 - twill * 54);
        rData[idx] = rv;
        rData[idx + 1] = rv;
        rData[idx + 2] = rv;
        rData[idx + 3] = 255;

        const bv = Math.round(78 + twill * 118);
        bData[idx] = bv;
        bData[idx + 1] = bv;
        bData[idx + 2] = bv;
        bData[idx + 3] = 255;
      }
    }

    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    bCtx.putImageData(bImg, 0, 0);

    // Stitched aerospace quilting rib lines
    for (const ry of [64, 128, 192]) {
      aCtx.fillStyle = 'rgba(26, 30, 52, 0.52)';
      aCtx.fillRect(0, ry - 1, size, 2.5);
      aCtx.fillStyle = 'rgba(204, 222, 248, 0.25)';
      aCtx.fillRect(0, ry + 1.5, size, 1.5);

      rCtx.fillStyle = 'rgb(165, 165, 165)';
      rCtx.fillRect(0, ry - 1, size, 3);

      bCtx.fillStyle = 'rgb(34, 34, 34)';
      bCtx.fillRect(0, ry - 1, size, 2.5);
      bCtx.fillStyle = 'rgb(196, 196, 196)';
      bCtx.fillRect(0, ry + 1.5, size, 2);
    }
  }

  return {
    map: finalizeTexture(alb.canvas, true, 3, 4),
    roughnessMap: finalizeTexture(rgh.canvas, false, 3, 4),
    bumpMap: finalizeTexture(bmp.canvas, false, 3, 4),
  };
}

/**
 * 5. Machined Diamond-Knurled Grip Rubber
 * Crisp 45-degree intersecting diamond pyramids for yoke horns, throttle & trim wheel.
 */
function buildKnurledGrip(): PbrMaterialMaps {
  const size = 256;
  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    const aImg = aCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const bImg = bCtx.createImageData(size, size);

    const aData = aImg.data;
    const rData = rImg.data;
    const bData = bImg.data;

    const pitch = 16; // pixels per diamond cell
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        // Rotated 45-deg coordinates for diamond pyramid facets
        const u = ((x + y) % pitch) / pitch;
        const v = (((x - y) % pitch) + pitch) % pitch / pitch;
        const triU = 1 - Math.abs(u * 2 - 1);
        const triV = 1 - Math.abs(v * 2 - 1);
        const height = Math.min(triU, triV);
        const peak = Math.pow(height, 0.72);

        const idx = (y * size + x) * 4;
        // Deep charcoal grip rubber with subtly lighter diamond ridges
        const c = Math.round(18 + peak * 36);
        aData[idx] = c;
        aData[idx + 1] = c;
        aData[idx + 2] = Math.round(c * 1.18);
        aData[idx + 3] = 255;

        // Grooves very matte (0.90), diamond crowns satin rubber (0.62)
        const rv = Math.round(230 - peak * 72);
        rData[idx] = rv;
        rData[idx + 1] = rv;
        rData[idx + 2] = rv;
        rData[idx + 3] = 255;

        // Crisp pyramid height for strong normal/bump grazing reflections
        const bv = Math.round(24 + peak * 224);
        bData[idx] = bv;
        bData[idx + 1] = bv;
        bData[idx + 2] = bv;
        bData[idx + 3] = 255;
      }
    }

    aCtx.putImageData(aImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    bCtx.putImageData(bImg, 0, 0);
  }

  return {
    map: finalizeTexture(alb.canvas, true, 3, 3),
    roughnessMap: finalizeTexture(rgh.canvas, false, 3, 3),
    bumpMap: finalizeTexture(bmp.canvas, false, 3, 3),
  };
}

/**
 * 6. Dark Vulcanized Rubber Canopy Weather-Seal Gasket
 * Fine molded EPDM elastomer micro-grain with longitudinal compression seal ribs.
 */
function buildRubberGasket(): PbrMaterialMaps {
  const size = 256;
  const rand = makeRng(197906);
  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    aCtx.fillStyle = '#14161c';
    aCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = '#d8d8d8'; // ~0.85 matte vulcanized rubber
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    // Fine rubber elastomer speckle
    for (let i = 0; i < 3600; i++) {
      const px = rand() * size;
      const py = rand() * size;
      const v = 14 + Math.round(rand() * 14);
      aCtx.fillStyle = `rgb(${v}, ${v + 1}, ${v + 4})`;
      aCtx.fillRect(px, py, 2, 2);

      const bv = 96 + Math.round(rand() * 64);
      bCtx.fillStyle = `rgb(${bv}, ${bv}, ${bv})`;
      bCtx.fillRect(px, py, 2, 2);
    }

    // Longitudinal molded extrusion seal ribs
    for (let ry = 16; ry < size; ry += 32) {
      aCtx.fillStyle = 'rgba(4, 5, 8, 0.72)';
      aCtx.fillRect(0, ry - 2, size, 3);
      aCtx.fillStyle = 'rgba(48, 52, 64, 0.28)';
      aCtx.fillRect(0, ry + 1, size, 2);
      bCtx.fillStyle = 'rgb(36, 36, 36)';
      bCtx.fillRect(0, ry - 2, size, 3);
      bCtx.fillStyle = 'rgb(176, 176, 176)';
      bCtx.fillRect(0, ry + 1, size, 2);
    }
  }

  return {
    map: finalizeTexture(alb.canvas, true, 4, 2),
    roughnessMap: finalizeTexture(rgh.canvas, false, 4, 2),
    bumpMap: finalizeTexture(bmp.canvas, false, 4, 2),
  };
}

/**
 * 7. Exterior Brushed-Aluminum Wing & Retro-1979 Livery Skin
 * Aerospace sheet-metal skin panels, flush rivet rows, inspection hatches, and warm amber/cyan trim stripes.
 */
function buildWingLivery(): PbrMaterialMaps {
  const size = 512;
  const rand = makeRng(197907);
  const alb = makeCanvas(size);
  const rgh = makeCanvas(size);
  const bmp = makeCanvas(size);

  if (alb.ctx && rgh.ctx && bmp.ctx) {
    const aCtx = alb.ctx;
    const rCtx = rgh.ctx;
    const bCtx = bmp.ctx;

    // Disciplined mid-bright brushed aerospace aluminum (no white bloom blowout in sun)
    aCtx.fillStyle = '#9aa6b6';
    aCtx.fillRect(0, 0, size, size);
    rCtx.fillStyle = '#626262'; // ~0.38 satin aerospace skin
    rCtx.fillRect(0, 0, size, size);
    bCtx.fillStyle = '#808080';
    bCtx.fillRect(0, 0, size, size);

    // Subtle spanwise panel tonal variation
    const panels = [0, 128, 256, 384];
    for (let i = 0; i < panels.length; i++) {
      const shade = i % 2 === 0 ? 156 : 146;
      aCtx.fillStyle = `rgb(${shade - 4}, ${shade + 2}, ${shade + 12})`;
      aCtx.fillRect(panels[i], 0, 128, size);
    }

    // Fine chordwise airflow micro-brushing
    for (let i = 0; i < 2000; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const len = 18 + rand() * 88;
      aCtx.fillStyle = rand() > 0.5 ? 'rgba(220, 232, 248, 0.08)' : 'rgba(32, 40, 56, 0.1)';
      aCtx.fillRect(x, y, 1.2, len);
    }

    // Retro-1979 Aerospace Livery Stripes (warm amber + dark slate + crisp cyan pin-stripe)
    aCtx.fillStyle = '#242938';
    aCtx.fillRect(0, 198, size, 58);
    aCtx.fillStyle = '#c88732';
    aCtx.fillRect(0, 206, size, 24);
    aCtx.fillStyle = '#209ab8';
    aCtx.fillRect(0, 236, size, 12);

    // Painted livery is slightly smoother satin than bare brushed aluminum
    rCtx.fillStyle = '#565656';
    rCtx.fillRect(0, 198, size, 58);

    // Panel seam grid + flush countersunk rivets + recessed inspection access hatches
    for (const px of [128, 256, 384]) {
      aCtx.fillStyle = 'rgba(22, 28, 40, 0.78)';
      aCtx.fillRect(px - 1, 0, 2, size);
      aCtx.fillStyle = 'rgba(226, 236, 250, 0.24)';
      aCtx.fillRect(px + 1, 0, 1.2, size);
      bCtx.fillStyle = 'rgb(24, 24, 24)';
      bCtx.fillRect(px - 1, 0, 2, size);
      rCtx.fillStyle = 'rgb(180, 180, 180)';
      rCtx.fillRect(px - 1, 0, 3, size);
    }
    for (const py of [128, 284, 412]) {
      aCtx.fillStyle = 'rgba(22, 28, 40, 0.70)';
      aCtx.fillRect(0, py - 1, size, 2);
      aCtx.fillStyle = 'rgba(226, 236, 250, 0.22)';
      aCtx.fillRect(0, py + 1, size, 1.2);
      bCtx.fillStyle = 'rgb(26, 26, 26)';
      bCtx.fillRect(0, py - 1, size, 2);
      rCtx.fillStyle = 'rgb(172, 172, 172)';
      rCtx.fillRect(0, py - 1, size, 3);
    }

    // Countersunk flush aerospace rivets lining all wing skin panel seams
    const drawWingRivet = (rx: number, ry: number) => {
      aCtx.fillStyle = 'rgba(26, 32, 46, 0.72)';
      aCtx.beginPath();
      aCtx.arc(rx, ry, 2.8, 0, Math.PI * 2);
      aCtx.fill();
      aCtx.fillStyle = '#c4cedc';
      aCtx.beginPath();
      aCtx.arc(rx, ry, 1.8, 0, Math.PI * 2);
      aCtx.fill();

      rCtx.fillStyle = 'rgb(148, 148, 148)';
      rCtx.beginPath();
      rCtx.arc(rx, ry, 2.8, 0, Math.PI * 2);
      rCtx.fill();

      bCtx.fillStyle = 'rgb(44, 44, 44)';
      bCtx.beginPath();
      bCtx.arc(rx, ry, 2.8, 0, Math.PI * 2);
      bCtx.fill();
      bCtx.fillStyle = 'rgb(154, 154, 154)';
      bCtx.beginPath();
      bCtx.arc(rx, ry, 1.7, 0, Math.PI * 2);
      bCtx.fill();
    };

    for (let step = 18; step < size; step += 28) {
      for (const px of [128, 256, 384]) {
        drawWingRivet(px - 8, step);
        drawWingRivet(px + 8, step);
      }
      for (const py of [128, 284, 412]) {
        if (Math.abs(step - 128) < 12 || Math.abs(step - 256) < 12 || Math.abs(step - 384) < 12) continue;
        drawWingRivet(step, py - 8);
        drawWingRivet(step, py + 8);
      }
    }

    // Contrasting anodized inspection access hatches (distinct metallic roughness contrast)
    const hatches: Array<[number, number, number, number]> = [
      [34, 44, 58, 52],
      [290, 44, 62, 50],
      [162, 358, 66, 38],
      [414, 304, 62, 54],
    ];
    for (const [hx, hy, hw, hh] of hatches) {
      aCtx.fillStyle = '#7e8a9c';
      aCtx.fillRect(hx, hy, hw, hh);
      aCtx.strokeStyle = 'rgba(20, 26, 38, 0.82)';
      aCtx.lineWidth = 2;
      aCtx.strokeRect(hx, hy, hw, hh);
      rCtx.fillStyle = '#848484'; // Slightly satin-matte contrast vs brushed aluminum surround
      rCtx.fillRect(hx, hy, hw, hh);
      bCtx.strokeStyle = 'rgb(30, 30, 30)';
      bCtx.lineWidth = 2;
      bCtx.strokeRect(hx, hy, hw, hh);
      drawWingRivet(hx + 7, hy + 7);
      drawWingRivet(hx + hw - 7, hy + 7);
      drawWingRivet(hx + 7, hy + hh - 7);
      drawWingRivet(hx + hw - 7, hy + hh - 7);
    }

    // Subtle stenciled "NO STEP" wing warning
    aCtx.fillStyle = 'rgba(24, 28, 38, 0.68)';
    aCtx.font = 'bold 20px ui-monospace, SFMono-Regular, monospace';
    aCtx.textAlign = 'center';
    aCtx.fillText('NO STEP // LAMINAR ZONE', 256, 336);
    aCtx.strokeStyle = 'rgba(24, 28, 38, 0.55)';
    aCtx.lineWidth = 2;
    aCtx.strokeRect(110, 314, 292, 34);
  }

  return {
    map: finalizeTexture(alb.canvas, true, 1, 1),
    roughnessMap: finalizeTexture(rgh.canvas, false, 1, 1),
    bumpMap: finalizeTexture(bmp.canvas, false, 1, 1),
  };
}

function finalizePlacardTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

function drawCornerRivets(ctx: CanvasRenderingContext2D, w: number, h: number, inset = 12, rad = 4.5): void {
  const pts: Array<[number, number]> = [
    [inset, inset],
    [w - inset, inset],
    [inset, h - inset],
    [w - inset, h - inset],
  ];
  for (const [rx, ry] of pts) {
    ctx.fillStyle = '#090b12';
    ctx.beginPath();
    ctx.arc(rx, ry, rad + 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#7e889a';
    ctx.beginPath();
    ctx.arc(rx, ry, rad, 0, Math.PI * 2);
    ctx.fill();
    // Allen hex socket center
    ctx.fillStyle = '#181c26';
    ctx.beginPath();
    ctx.arc(rx, ry, rad * 0.48, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * 8. Left Side Console Ron Cobb (Alien 1979) Silk-Screened Switch Legend Faceplate
 */
function buildLeftConsoleLegend(): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Deep matte anodized console faceplate
    ctx.fillStyle = '#10131c';
    ctx.fillRect(0, 0, w, h);

    // Subtle edge bevel / contact AO frame
    ctx.strokeStyle = 'rgba(200, 214, 232, 0.22)';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Upper toggle switch legend bank
    ctx.fillStyle = '#d8d2be';
    ctx.font = 'bold 13px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('SYSTEMS // PWR BUS', w * 0.5, 28);

    ctx.strokeStyle = 'rgba(216, 210, 190, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(18, 36);
    ctx.lineTo(w - 18, 36);
    ctx.stroke();

    const rows: Array<[string, string, number]> = [
      ['DE-ICE', 'PITOT', 72],
      ['AVIONICS', 'GYRO', 120],
      ['BUS TIE', 'AUX PWR', 168],
    ];
    ctx.font = 'bold 11.5px ui-monospace, SFMono-Regular, monospace';
    for (const [lText, rText, ry] of rows) {
      ctx.fillStyle = '#e2dcc8';
      ctx.fillText(lText, w * 0.28, ry);
      ctx.fillText(rText, w * 0.72, ry);
      ctx.fillStyle = 'rgba(130, 218, 235, 0.72)';
      ctx.font = '9px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText('ON', w * 0.28, ry - 14);
      ctx.fillText('ON', w * 0.72, ry - 14);
      ctx.font = 'bold 11.5px ui-monospace, SFMono-Regular, monospace';
    }

    // Hazard-framed MASTER ARM zone (mid-console matching guardCover location)
    const hzX = 24;
    const hzY = 212;
    const hzW = w - 48;
    const hzH = 92;
    ctx.save();
    ctx.beginPath();
    ctx.rect(hzX, hzY, hzW, hzH);
    ctx.clip();
    ctx.fillStyle = '#181a24';
    ctx.fillRect(hzX, hzY, hzW, hzH);
    ctx.strokeStyle = '#c89b2c';
    ctx.lineWidth = 7;
    for (let d = -hzH; d < hzW + hzH; d += 18) {
      ctx.beginPath();
      ctx.moveTo(hzX + d, hzY);
      ctx.lineTo(hzX + d - hzH, hzY + hzH);
      ctx.stroke();
    }
    ctx.restore();

    ctx.fillStyle = '#12141e';
    ctx.fillRect(hzX + 10, hzY + 10, hzW - 20, hzH - 20);
    ctx.strokeStyle = '#d4a63a';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(hzX + 10, hzY + 10, hzW - 20, hzH - 20);

    ctx.fillStyle = '#f2c968';
    ctx.font = 'bold 14px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('MASTER ARM', w * 0.5, hzY + 29);
    ctx.fillStyle = '#e06470';
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('LIFT GUARD TO ARM', w * 0.5, hzY + hzH - 16);

    // Lower Circuit Breaker Matrix labels
    ctx.fillStyle = '#c8c4b4';
    ctx.font = 'bold 12px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('CIRCUIT BREAKERS', w * 0.5, 336);
    ctx.strokeStyle = 'rgba(200, 196, 180, 0.28)';
    ctx.beginPath();
    ctx.moveTo(22, 344);
    ctx.lineTo(w - 22, 344);
    ctx.stroke();

    const cbRows = ['CRT  5A', 'SAS 10A', 'HYD 15A', 'ICE 20A'];
    ctx.font = 'bold 10.5px ui-monospace, SFMono-Regular, monospace';
    ctx.fillStyle = 'rgba(220, 224, 232, 0.78)';
    for (let r = 0; r < cbRows.length; r++) {
      ctx.fillText(cbRows[r], w * 0.5, 368 + r * 32);
    }

    drawCornerRivets(ctx, w, h, 14, 4);
  }
  return finalizePlacardTexture(canvas);
}

/**
 * 9. Right Side Console Ron Cobb Silk-Screened Legend Faceplate
 */
function buildRightConsoleLegend(): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#10131c';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(200, 214, 232, 0.22)';
    ctx.lineWidth = 3;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    ctx.fillStyle = '#d8d2be';
    ctx.font = 'bold 13px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('ENV // ECS CONTROL', w * 0.5, 28);
    ctx.strokeStyle = 'rgba(216, 210, 190, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(18, 36);
    ctx.lineTo(w - 18, 36);
    ctx.stroke();

    const swRows: Array<[string, string, number]> = [
      ['BLEED', 'VENT', 72],
      ['CABIN', 'DEMIST', 120],
      ['NAV LT', 'STROBE', 168],
    ];
    ctx.font = 'bold 11.5px ui-monospace, SFMono-Regular, monospace';
    for (const [lText, rText, ry] of swRows) {
      ctx.fillStyle = '#e2dcc8';
      ctx.fillText(lText, w * 0.28, ry);
      ctx.fillText(rText, w * 0.72, ry);
    }

    // Annunciator strip callout tags
    ctx.fillStyle = '#8ad8eb';
    ctx.font = 'bold 11px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('WX / TERRAIN STATUS', w * 0.5, 214);
    const annLabels = ['ICE', 'WET', 'IMC', 'GPWS'];
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'left';
    for (let i = 0; i < annLabels.length; i++) {
      ctx.fillStyle = i === 3 ? '#f2c968' : '#b4dce8';
      ctx.fillText(annLabels[i], 20, 248 + i * 38);
    }

    // Rotary environmental dial ticks
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d8d2be';
    ctx.font = 'bold 11px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('CABIN TEMP', w * 0.5, 412);
    ctx.fillText('FLOW MIX', w * 0.5, 466);

    // Bottom Ron Cobb boundary-layer technical stencil
    ctx.fillStyle = '#c89b2c';
    ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('WARN: BOUNDARY LAYER', w * 0.5, 495);

    drawCornerRivets(ctx, w, h, 14, 4);
  }
  return finalizePlacardTexture(canvas);
}

/**
 * 10. Riveted 1979 Aerospace Data Placard (VNE 280 KT / SERIAL 79-01 / WARN: BOUNDARY LAYER)
 */
function buildDashDataPlate(): THREE.CanvasTexture {
  const w = 512;
  const h = 160;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Dark etched-anodized aluminum plate with brushed satin border
    ctx.fillStyle = '#151820';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = '#9aa6b8';
    ctx.lineWidth = 5;
    ctx.strokeRect(5, 5, w - 10, h - 10);

    // Top amber manufacturer band
    ctx.fillStyle = '#c49634';
    ctx.fillRect(14, 14, w - 28, 32);
    ctx.fillStyle = '#11141c';
    ctx.font = 'bold 20px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('LAMINAR AEROSPACE // SERIAL 79-01', w * 0.5, 30);

    // Core operating limits
    ctx.fillStyle = '#e8e2cc';
    ctx.font = 'bold 22px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('VNE 280 KT   •   LIMIT +7.5 / -2.5 G', w * 0.5, 76);

    // Divider line
    ctx.strokeStyle = 'rgba(200, 194, 174, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(28, 100);
    ctx.lineTo(w - 28, 100);
    ctx.stroke();

    // Ron Cobb caution stencil
    ctx.fillStyle = '#e5a93c';
    ctx.font = 'bold 17px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('WARN: BOUNDARY LAYER SEPARATION > 15° α', w * 0.5, 126);

    drawCornerRivets(ctx, w, h, 18, 5.5);
  }
  return finalizePlacardTexture(canvas);
}

/**
 * 11. Tiny Riveted Aviation Compass Deviation Card (mounted directly under Whiskey Compass)
 */
function buildCompassDeviationCard(): THREE.CanvasTexture {
  const w = 256;
  const h = 112;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#14171f';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#9aa4b4';
    ctx.lineWidth = 3;
    ctx.strokeRect(3, 3, w - 6, h - 6);

    ctx.fillStyle = '#e5c166';
    ctx.font = 'bold 13px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('COMPASS DEVIATION // 79-A', w * 0.5, 20);

    // Table grid
    ctx.strokeStyle = 'rgba(216, 212, 196, 0.38)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(14, 28, w - 28, 70);
    ctx.beginPath();
    ctx.moveTo(14, 51);
    ctx.lineTo(w - 14, 51);
    ctx.moveTo(14, 74);
    ctx.lineTo(w - 14, 74);
    ctx.stroke();

    ctx.font = 'bold 12px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#c8f0fa';
    ctx.fillText('FOR   N   3   6   E  12  15', 22, 44);
    ctx.fillStyle = '#ede8d6';
    ctx.fillText('STR 000 031 060 091 120 149', 22, 67);
    ctx.fillStyle = '#c8f0fa';
    ctx.fillText('FOR   S  21  24   W  30  33', 22, 90);

    drawCornerRivets(ctx, w, h, 9, 3);
  }
  return finalizePlacardTexture(canvas);
}

/**
 * 12. Illuminated Pitch-Trim Stencil Placard (NOSE DN / PITCH TRIM / NOSE UP)
 */
function buildPitchTrimPlacard(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#11141d';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(200, 210, 224, 0.32)';
    ctx.lineWidth = 2;
    ctx.strokeRect(3, 3, w - 6, h - 6);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#e8c468';
    ctx.font = 'bold 14px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('NOSE DN', w * 0.5, 28);
    ctx.fillText('NOSE UP', w * 0.5, h - 18);

    ctx.fillStyle = '#d8e8f2';
    ctx.font = 'bold 13px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText('PITCH', w * 0.5, h * 0.5 - 10);
    ctx.fillText('TRIM', w * 0.5, h * 0.5 + 12);

    // Tick scale on left edge
    ctx.strokeStyle = '#92dff0';
    ctx.lineWidth = 2;
    for (let y = 44; y <= h - 40; y += 16) {
      const isMid = Math.abs(y - h * 0.5) < 9;
      ctx.beginPath();
      ctx.moveTo(10, y);
      ctx.lineTo(isMid ? 28 : 20, y);
      ctx.stroke();
    }

    drawCornerRivets(ctx, w, h, 8, 2.6);
  }
  return finalizePlacardTexture(canvas);
}

/**
 * 13. High-DPI 1979 Split-Legend Dark-Smoked Glass Master Caution & Warning (CWP) Tile Pair.
 * `map` renders authentic dark smoked-glass dead-front housing (matte dark when inactive at emissive 0.04).
 * `emissiveMap` renders warm backlit 1979 tungsten/LED split-legend glow with subtle filament falloff!
 */
function buildSplitLegendLampPair(
  topLabel: string,
  subLabel: string,
  litColorHex: string,
  litAccentHex: string,
  isCritical: boolean
): LampTexturePair {
  const w = 256;
  const h = 128;

  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = w;
  diffCanvas.height = h;
  const dCtx = diffCanvas.getContext('2d');

  const emitCanvas = document.createElement('canvas');
  emitCanvas.width = w;
  emitCanvas.height = h;
  const eCtx = emitCanvas.getContext('2d');

  if (dCtx && eCtx) {
    // --- Diffuse map: dead-front dark smoked aviation glass ---
    const glassGrad = dCtx.createLinearGradient(0, 0, 0, h);
    glassGrad.addColorStop(0, '#13151d');
    glassGrad.addColorStop(0.5, '#0b0d13');
    glassGrad.addColorStop(1, '#090a10');
    dCtx.fillStyle = glassGrad;
    dCtx.fillRect(0, 0, w, h);

    // Recessed molded polycarbonate lens rim bezel
    dCtx.strokeStyle = '#252a36';
    dCtx.lineWidth = 6;
    dCtx.strokeRect(3, 3, w - 6, h - 6);
    dCtx.strokeStyle = 'rgba(180, 198, 222, 0.14)';
    dCtx.lineWidth = 1.5;
    dCtx.strokeRect(8, 8, w - 16, h - 16);

    // Subtle smoked split-legend horizontal divider hair-line
    dCtx.fillStyle = 'rgba(200, 206, 218, 0.16)';
    dCtx.fillRect(16, 79, w - 32, 2);

    // Faint etched dead-front legend visible softly when unlit
    dCtx.textAlign = 'center';
    dCtx.textBaseline = 'middle';
    dCtx.fillStyle = 'rgba(165, 174, 188, 0.24)';
    dCtx.font = 'bold 42px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillText(topLabel, w * 0.5, 46);
    dCtx.font = 'bold 21px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillStyle = 'rgba(148, 158, 174, 0.20)';
    dCtx.fillText(subLabel, w * 0.5, 101);

    // --- Emissive map: warm backlit tungsten/LED split-legend optics ---
    eCtx.fillStyle = '#030407';
    eCtx.fillRect(0, 0, w, h);

    // Warm filament chamber glow inside the smoked glass diffuser
    const bulbGrad = eCtx.createRadialGradient(w * 0.5, h * 0.44, 14, w * 0.5, h * 0.5, w * 0.56);
    bulbGrad.addColorStop(0, litColorHex);
    bulbGrad.addColorStop(0.68, litColorHex);
    bulbGrad.addColorStop(1, '#120806');
    eCtx.save();
    eCtx.globalAlpha = isCritical ? 0.34 : 0.28;
    eCtx.fillStyle = bulbGrad;
    eCtx.fillRect(10, 10, w - 20, h - 20);
    eCtx.restore();

    // Glowing inner aperture border frame
    eCtx.strokeStyle = litColorHex;
    eCtx.lineWidth = 3.5;
    eCtx.strokeRect(11, 11, w - 22, h - 22);

    // Crisp illuminated horizontal split-legend divider bar
    eCtx.fillStyle = litColorHex;
    eCtx.fillRect(18, 79, w - 36, 2.5);

    // Razor-sharp glowing primary legend text
    eCtx.textAlign = 'center';
    eCtx.textBaseline = 'middle';
    eCtx.shadowColor = litColorHex;
    eCtx.shadowBlur = 10;
    eCtx.fillStyle = litAccentHex;
    eCtx.font = 'bold 42px ui-monospace, SFMono-Regular, monospace';
    eCtx.fillText(topLabel, w * 0.5, 46);

    // Illuminated lower split-legend sub-tag
    eCtx.shadowBlur = 6;
    eCtx.fillStyle = litColorHex;
    eCtx.font = 'bold 21px ui-monospace, SFMono-Regular, monospace';
    eCtx.fillText(subLabel, w * 0.5, 101);
    eCtx.shadowBlur = 0;
  }

  return {
    map: finalizePlacardTexture(diffCanvas),
    emissiveMap: finalizePlacardTexture(emitCanvas),
  };
}

function buildCwpLampLibrary(): Record<CwpLampKey, LampTexturePair> {
  return {
    terrain: buildSplitLegendLampPair('TERRAIN', 'PULL UP', '#ff2d46', '#ffd2d8', true),
    stall: buildSplitLegendLampPair('STALL', 'AOA SEP', '#ff2d46', '#ffd2d8', true),
    ice: buildSplitLegendLampPair('ICE', 'DE-ICE', '#ffae24', '#ffebb8', false),
    overG: buildSplitLegendLampPair('OVER-G', 'LIMIT', '#ff2d46', '#ffd2d8', true),
    shear: buildSplitLegendLampPair('SHEAR', 'SOAR', '#ffae24', '#ffebb8', false),
    gndEff: buildSplitLegendLampPair('GND EFF', 'CUSHION', '#f5c446', '#fff0be', false),
    spray: buildSplitLegendLampPair('SPRAY', 'HYDRO', '#24e2d4', '#ccf8f4', false),
    venturi: buildSplitLegendLampPair('VENTURI', 'GORGE', '#18d4f4', '#ccf4ff', false),
    ridge: buildSplitLegendLampPair('RIDGE', 'UPDRAFT', '#4ee68c', '#d0fbe0', false),
    sling: buildSplitLegendLampPair('SLING', 'ORBITAL', '#f5c446', '#fff0be', false),
  };
}

/** Draw authentic 1979 7-segment LED numerals onto a 2D canvas context. */
function drawSevenSegmentText(
  ctx: CanvasRenderingContext2D,
  text: string,
  startX: number,
  topY: number,
  digitW: number,
  digitH: number,
  thickness: number,
  litColor: string,
  dimColor: string
): void {
  // Segments: [top, topRight, botRight, bot, botLeft, topLeft, mid]
  const SEG_MAP: Record<string, number[]> = {
    '0': [1, 1, 1, 1, 1, 1, 0],
    '1': [0, 1, 1, 0, 0, 0, 0],
    '2': [1, 1, 0, 1, 1, 0, 1],
    '3': [1, 1, 1, 1, 0, 0, 1],
    '4': [0, 1, 1, 0, 0, 1, 1],
    '5': [1, 0, 1, 1, 0, 1, 1],
    '6': [1, 0, 1, 1, 1, 1, 1],
    '7': [1, 1, 1, 0, 0, 0, 0],
    '8': [1, 1, 1, 1, 1, 1, 1],
    '9': [1, 1, 1, 1, 0, 1, 1],
  };

  let cx = startX;
  const halfH = digitH * 0.5;
  const t = thickness;
  const g = t * 0.45;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '.') {
      ctx.fillStyle = litColor;
      ctx.fillRect(cx + 1, topY + digitH - t * 1.15, t * 1.1, t * 1.1);
      cx += t * 2.1;
      continue;
    }
    const segs = SEG_MAP[ch];
    if (!segs) {
      cx += digitW * 0.55;
      continue;
    }

    const drawSeg = (idx: number, x: number, y: number, w: number, h: number) => {
      ctx.fillStyle = segs[idx] ? litColor : dimColor;
      ctx.fillRect(x, y, w, h);
    };

    // 0: top
    drawSeg(0, cx + t * 0.7, topY, digitW - t * 1.4, t);
    // 1: top-right
    drawSeg(1, cx + digitW - t, topY + g + t * 0.5, t, halfH - t - g);
    // 2: bot-right
    drawSeg(2, cx + digitW - t, topY + halfH + g * 0.6, t, halfH - t - g);
    // 3: bot
    drawSeg(3, cx + t * 0.7, topY + digitH - t, digitW - t * 1.4, t);
    // 4: bot-left
    drawSeg(4, cx, topY + halfH + g * 0.6, t, halfH - t - g);
    // 5: top-left
    drawSeg(5, cx, topY + g + t * 0.5, t, halfH - t - g);
    // 6: mid
    drawSeg(6, cx + t * 0.8, topY + halfH - t * 0.5, digitW - t * 1.6, t);

    cx += digitW + t * 1.55;
  }
}

/**
 * 14. Tactile 1979 Aviation VHF Headset Radio Stack Faceplate (`243.00 CHORUS // 121.50 GRD`).
 */
function buildVhfRadioFaceplate(): LampTexturePair {
  const w = 512;
  const h = 256;

  const diffCanvas = document.createElement('canvas');
  diffCanvas.width = w;
  diffCanvas.height = h;
  const dCtx = diffCanvas.getContext('2d');

  const emitCanvas = document.createElement('canvas');
  emitCanvas.width = w;
  emitCanvas.height = h;
  const eCtx = emitCanvas.getContext('2d');

  if (dCtx && eCtx) {
    // --- Diffuse faceplate: dark anodized Collins/King 1979 aviation comm stack ---
    dCtx.fillStyle = '#11141c';
    dCtx.fillRect(0, 0, w, h);

    // Brushed rack frame border
    dCtx.strokeStyle = '#6f798a';
    dCtx.lineWidth = 4;
    dCtx.strokeRect(4, 4, w - 8, h - 8);

    // Header label bar
    dCtx.fillStyle = '#1b202c';
    dCtx.fillRect(10, 10, w - 20, 28);
    dCtx.fillStyle = '#d6d0bc';
    dCtx.font = 'bold 16px ui-monospace, SFMono-Regular, monospace';
    dCtx.textAlign = 'left';
    dCtx.textBaseline = 'middle';
    dCtx.fillText('VHF COMM-1 // HEADSET', 22, 24);
    dCtx.textAlign = 'right';
    dCtx.fillStyle = '#e2b652';
    dCtx.fillText('UHF-MIL 79', w - 22, 24);

    // Recessed smoked-amber LED frequency window
    const winX = 20;
    const winY = 48;
    const winW = 340;
    const winH = 114;
    dCtx.fillStyle = '#070507';
    dCtx.fillRect(winX, winY, winW, winH);
    dCtx.strokeStyle = '#484f5e';
    dCtx.lineWidth = 3;
    dCtx.strokeRect(winX, winY, winW, winH);

    // Subtle divider inside frequency glass
    dCtx.fillStyle = 'rgba(255, 184, 62, 0.22)';
    dCtx.fillRect(winX + 10, winY + 62, winW - 20, 1.5);

    // Active 7-segment 243.00 CHORUS + Standby 121.50 GRD on diffuse
    drawSevenSegmentText(dCtx, '243.00', winX + 16, winY + 12, 22, 40, 4.2, '#ffb638', '#221409');
    dCtx.textAlign = 'right';
    dCtx.fillStyle = '#ffd27a';
    dCtx.font = 'bold 16px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillText('CHORUS', winX + winW - 14, winY + 26);
    dCtx.fillStyle = '#8ad8eb';
    dCtx.font = 'bold 12px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillText('ACT MHz', winX + winW - 14, winY + 46);

    drawSevenSegmentText(dCtx, '121.50', winX + 16, winY + 72, 16, 30, 3.2, '#d88c28', '#1d1208');
    dCtx.fillStyle = '#d4a652';
    dCtx.font = 'bold 15px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillText('121.50 GRD', winX + winW - 14, winY + 89);

    // Right-side RX lamp bay frame & stencil
    dCtx.fillStyle = '#090b10';
    dCtx.fillRect(376, 48, 114, 114);
    dCtx.strokeStyle = '#4a5262';
    dCtx.lineWidth = 2.5;
    dCtx.strokeRect(376, 48, 114, 114);
    dCtx.textAlign = 'center';
    dCtx.fillStyle = '#c8c2b0';
    dCtx.font = 'bold 13px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillText('HEADSET', 433, 66);
    dCtx.fillText('SQ / MON', 433, 148);

    // Bottom rotary knob & switch legend strip
    dCtx.fillStyle = '#d6d0bc';
    dCtx.font = 'bold 14px ui-monospace, SFMono-Regular, monospace';
    dCtx.fillText('VOL', 78, 236);
    dCtx.fillText('SQUELCH', 194, 236);
    dCtx.fillText('INTERCOM', 322, 236);
    dCtx.fillStyle = '#e5b850';
    dCtx.fillText('GUARD', 436, 236);

    // Dial tick arcs around VOL & SQUELCH positions
    dCtx.strokeStyle = 'rgba(216, 210, 190, 0.55)';
    dCtx.lineWidth = 2;
    for (const kx of [78, 194]) {
      for (let t = 0; t <= 8; t++) {
        const a = (-135 + (t / 8) * 270 - 90) * (Math.PI / 180);
        dCtx.beginPath();
        dCtx.moveTo(kx + Math.cos(a) * 24, 196 + Math.sin(a) * 24);
        dCtx.lineTo(kx + Math.cos(a) * 31, 196 + Math.sin(a) * 31);
        dCtx.stroke();
      }
    }

    drawCornerRivets(dCtx, w, h, 14, 4.5);

    // --- Emissive map: ONLY the warm amber 7-segment LEDs & faint backlit tags ---
    eCtx.fillStyle = '#000000';
    eCtx.fillRect(0, 0, w, h);

    eCtx.shadowColor = '#ff9d1c';
    eCtx.shadowBlur = 9;
    drawSevenSegmentText(eCtx, '243.00', winX + 16, winY + 12, 22, 40, 4.2, '#ffbe42', '#0b0502');
    eCtx.shadowBlur = 5;
    drawSevenSegmentText(eCtx, '121.50', winX + 16, winY + 72, 16, 30, 3.2, '#db8c24', '#080401');

    eCtx.textAlign = 'right';
    eCtx.textBaseline = 'middle';
    eCtx.fillStyle = '#ffca66';
    eCtx.font = 'bold 16px ui-monospace, SFMono-Regular, monospace';
    eCtx.fillText('CHORUS', winX + winW - 14, winY + 26);
    eCtx.fillStyle = '#5edef0';
    eCtx.font = 'bold 12px ui-monospace, SFMono-Regular, monospace';
    eCtx.fillText('ACT MHz', winX + winW - 14, winY + 46);
    eCtx.fillStyle = '#d49636';
    eCtx.font = 'bold 15px ui-monospace, SFMono-Regular, monospace';
    eCtx.fillText('121.50 GRD', winX + winW - 14, winY + 89);

    // Subtle edge-lit amber panel labels
    eCtx.shadowBlur = 0;
    eCtx.textAlign = 'center';
    eCtx.fillStyle = 'rgba(218, 178, 110, 0.28)';
    eCtx.font = 'bold 14px ui-monospace, SFMono-Regular, monospace';
    eCtx.fillText('VOL', 78, 236);
    eCtx.fillText('SQUELCH', 194, 236);
    eCtx.fillText('INTERCOM', 322, 236);
  }

  return {
    map: finalizePlacardTexture(diffCanvas),
    emissiveMap: finalizePlacardTexture(emitCanvas),
  };
}

/**
 * 15. VHF Headset Active Transmission (`RX`) Smoked-Amber Annunciator Lamp Tile.
 */
function buildVhfRxLamp(): LampTexturePair {
  return buildSplitLegendLampPair('RX', 'VHF COM', '#ffaa1e', '#fff0b8', false);
}

/**
 * 16. Engraved 1979 Brushed-Aluminum Physical Cockpit Control Reference Rail Placards.
 */
function buildControlRailPlacard(segments: Array<{ label: string; keys: string }>): THREE.CanvasTexture {
  const w = 1024;
  const h = 128;
  const rand = makeRng(197916 + segments.length * 37);

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Dark etched brushed-anodized aerospace aluminum plate
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#1e232f');
    bgGrad.addColorStop(0.5, '#141822');
    bgGrad.addColorStop(1, '#10131b');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal brushed-aluminum hairline streaks
    for (let i = 0; i < 360; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const len = 40 + rand() * 160;
      ctx.fillStyle = rand() > 0.5 ? 'rgba(210, 224, 245, 0.045)' : 'rgba(6, 8, 14, 0.09)';
      ctx.fillRect(x, y, len, 1.2);
    }

    // Crisp milled chamfered satin-aluminum outer border
    ctx.strokeStyle = '#8b96a8';
    ctx.lineWidth = 4;
    ctx.strokeRect(5, 5, w - 10, h - 10);
    ctx.strokeStyle = 'rgba(240, 200, 108, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(12, 12, w - 24, h - 24);

    // Distribute engraved control segments evenly across the rail
    const padX = 36;
    const usableW = w - padX * 2;
    const count = segments.length;
    const cellW = usableW / count;

    ctx.textBaseline = 'middle';
    for (let i = 0; i < count; i++) {
      const seg = segments[i];
      const cx = padX + cellW * (i + 0.5);

      // Vertical milled divider bar between control callouts
      if (i > 0) {
        const divX = padX + cellW * i;
        ctx.fillStyle = 'rgba(182, 194, 212, 0.36)';
        ctx.fillRect(divX - 1, 24, 2, h - 48);
      }

      // Engraved control label + high-contrast amber key-binding legend
      const isCompact = count >= 6;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#c8d6e4';
      ctx.font = isCompact
        ? 'bold 21px ui-monospace, SFMono-Regular, monospace'
        : 'bold 24px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(seg.label, cx, 42);

      // Recessed etched key badge pill
      const badgeW = Math.min(cellW - 20, isCompact ? 116 : 158);
      const badgeH = 38;
      const bx = cx - badgeW * 0.5;
      const by = 66;
      ctx.fillStyle = 'rgba(8, 11, 18, 0.85)';
      ctx.fillRect(bx, by, badgeW, badgeH);
      ctx.strokeStyle = '#d9a944';
      ctx.lineWidth = 2;
      ctx.strokeRect(bx, by, badgeW, badgeH);

      ctx.fillStyle = '#ffe08a';
      ctx.font = isCompact
        ? 'bold 24px ui-monospace, SFMono-Regular, monospace'
        : 'bold 27px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(seg.keys, cx, by + badgeH * 0.5 + 1);
    }

    drawCornerRivets(ctx, w, h, 20, 5.5);
  }
  return finalizePlacardTexture(canvas);
}

/**
 * 17. Disciplined Satin-Matte Anodized Placard Roughness Map (zero white specular bloom blowout).
 * Center ~0.62 satin-matte, hairline brushing variation, subtly burnished ~0.46 perimeter edge wear.
 */
function buildPlacardRoughnessMap(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const rand = makeRng(197917);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Base ~0.62 roughness (158 / 255)
    ctx.fillStyle = 'rgb(158, 158, 158)';
    ctx.fillRect(0, 0, w, h);

    // Subtle burnished satin edge wear (~0.46 roughness) along chamfer perimeter
    ctx.strokeStyle = 'rgb(118, 118, 118)';
    ctx.lineWidth = 8;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Fine horizontal hairline brushing roughness modulation
    for (let i = 0; i < 240; i++) {
      const x = rand() * w;
      const y = rand() * h;
      const len = 18 + rand() * 88;
      const v = rand() > 0.5 ? 140 : 178;
      ctx.fillStyle = `rgba(${v}, ${v}, ${v}, 0.35)`;
      ctx.fillRect(x, y, len, 1.2);
    }

    // Light thumb/handling wear patches near corners
    for (const [cx, cy] of [
      [18, 18],
      [w - 18, 18],
      [18, h - 18],
      [w - 18, h - 18],
    ]) {
      const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, 22);
      g.addColorStop(0, 'rgba(122, 122, 122, 0.45)');
      g.addColorStop(1, 'rgba(158, 158, 158, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - 24, cy - 24, 48, 48);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 18. Warm Amber-Etched Engraved Cockpit Bezel Placard Decal Texture Helper.
 * Cached by spec key so repeated calls across tiers/rebuilds are zero-cost.
 * Disciplined mid-value metallic palette ensures crisp readability with zero bloom blowout.
 */
export function createEngravedPlacardTexture(spec: EngravedPlacardSpec): THREE.CanvasTexture {
  const w = spec.width ?? 256;
  const h = spec.height ?? 80;
  const accentHex = spec.accentHex ?? '#e0b058';
  const borderTint = spec.borderTint ?? '#8b7752';
  const subtext = spec.subtext ?? '';
  const seed = spec.seed ?? (197918 + spec.title.length * 131 + subtext.length * 17);
  const cacheKey = `${w}x${h}|${spec.title}|${subtext}|${accentHex}|${borderTint}|${seed}`;
  const existing = cachedEngravedPlacards.get(cacheKey);
  if (existing) return existing;

  const rand = makeRng(seed);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // Dark anodized bronze-slate brushed plate
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#1a1715');
    bgGrad.addColorStop(0.5, '#121011');
    bgGrad.addColorStop(1, '#0c0b0e');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle horizontal brushed metallic grain
    for (let i = 0; i < Math.round((w * h) / 70); i++) {
      const x = rand() * w;
      const y = rand() * h;
      const len = 18 + rand() * (w * 0.42);
      ctx.fillStyle = rand() > 0.48 ? 'rgba(218, 196, 152, 0.045)' : 'rgba(6, 5, 8, 0.12)';
      ctx.fillRect(x, y, len, 1);
    }

    // Subtle edge-wear metallic scuff specks along bezel rim
    for (let i = 0; i < 28; i++) {
      const onVert = rand() > 0.5;
      const sx = onVert ? (rand() > 0.5 ? 2 + rand() * 5 : w - 7 + rand() * 5) : 6 + rand() * (w - 12);
      const sy = onVert ? 6 + rand() * (h - 12) : (rand() > 0.5 ? 2 + rand() * 4 : h - 6 + rand() * 4);
      ctx.fillStyle = 'rgba(186, 162, 118, 0.16)';
      ctx.fillRect(sx, sy, 2 + rand() * 4, 1.2);
    }

    // Milled metallic outer border + recessed warm-amber inner hairline groove
    ctx.strokeStyle = borderTint;
    ctx.lineWidth = Math.max(2, h * 0.035);
    ctx.strokeRect(2.5, 2.5, w - 5, h - 5);

    ctx.strokeStyle = accentHex;
    ctx.globalAlpha = 0.42;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(8, 8, w - 16, h - 16);
    ctx.globalAlpha = 1;

    // Corner machined micro-rivets
    const rivetInset = Math.max(9, Math.min(13, h * 0.18));
    const rivetRad = Math.max(2.2, Math.min(3.4, h * 0.046));
    drawCornerRivets(ctx, w, h, rivetInset, rivetRad);

    // Crisp engraved warm-amber typography with subtle dark recessed drop offset
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const hasSub = subtext.length > 0;
    const titleSize = Math.round(hasSub ? h * 0.34 : h * 0.43);
    const titleY = hasSub ? h * 0.38 : h * 0.51;

    ctx.font = `bold ${titleSize}px ui-monospace, SFMono-Regular, monospace`;
    ctx.fillStyle = 'rgba(4, 3, 5, 0.85)';
    ctx.fillText(spec.title, w * 0.5 + 1.2, titleY + 1.4);
    ctx.fillStyle = accentHex;
    ctx.fillText(spec.title, w * 0.5, titleY);

    if (hasSub) {
      const subSize = Math.round(h * 0.2);
      ctx.font = `bold ${subSize}px ui-monospace, SFMono-Regular, monospace`;
      ctx.fillStyle = 'rgba(4, 3, 5, 0.82)';
      ctx.fillText(subtext, w * 0.5 + 1, h * 0.72 + 1);
      ctx.fillStyle = '#b4a88e';
      ctx.fillText(subtext, w * 0.5, h * 0.72);
    }
  }

  const tex = finalizePlacardTexture(canvas);
  cachedEngravedPlacards.set(cacheKey, tex);
  return tex;
}

function buildInstrumentPlacards(): Record<InstrumentPlacardKey, THREE.CanvasTexture> {
  return {
    ias: createEngravedPlacardTexture({
      title: 'IAS · MACH',
      subtext: 'VMO 250 / M 0.82',
      accentHex: '#e0b058',
      borderTint: '#8e7a56',
      seed: 197931,
    }),
    energy: createEngravedPlacardTexture({
      title: 'dE/dt · SEAT G',
      subtext: 'PK-G TELLTALE',
      accentHex: '#e0b058',
      borderTint: '#8e7a56',
      seed: 197932,
    }),
    aoa: createEngravedPlacardTexture({
      title: 'AOA VANE',
      subtext: 'STALL > 15°',
      accentHex: '#d8a64c',
      borderTint: '#847254',
      seed: 197933,
    }),
    blc: createEngravedPlacardTexture({
      title: 'BLC SUCT',
      subtext: 'Δα +1.8° · PUMP',
      accentHex: '#d8a64c',
      borderTint: '#7a887c',
      seed: 197934,
    }),
    karman: createEngravedPlacardTexture({
      title: 'KARMAN BARO',
      subtext: '1013 → VAC',
      accentHex: '#e2b65c',
      borderTint: '#8c7a58',
      seed: 197935,
    }),
    sasLaw: createEngravedPlacardTexture({
      title: 'SAS · LAW',
      subtext: 'HOLD / DIR',
      accentHex: '#d8a850',
      borderTint: '#80745c',
      seed: 197936,
    }),
    coandaHalo: createEngravedPlacardTexture({
      title: '8-SEC COANDA',
      subtext: 'RIM ATTACH',
      accentHex: '#dfae54',
      borderTint: '#88728a',
      seed: 197941,
    }),
    rotorTach: createEngravedPlacardTexture({
      title: 'ROTOR · GYRO',
      subtext: 'RPM / PRECESS',
      accentHex: '#dfae54',
      borderTint: '#8c7890',
      seed: 197942,
    }),
    drift: createEngravedPlacardTexture({
      title: 'DRIFT Q / E',
      subtext: 'HOLONOMIC',
      accentHex: '#e0b058',
      borderTint: '#807090',
      seed: 197943,
    }),
    mhdFlux: createEngravedPlacardTexture({
      title: 'MHD · LORENTZ',
      subtext: 'ΔCDi CANCEL',
      accentHex: '#e2b254',
      borderTint: '#a08446',
      seed: 197951,
    }),
    sculptor: createEngravedPlacardTexture({
      title: 'SCULPTOR COIL',
      subtext: 'SPACE · RING',
      accentHex: '#e2b254',
      borderTint: '#a08446',
      seed: 197952,
    }),
    shockCone: createEngravedPlacardTexture({
      title: 'MACH · SHOCK',
      subtext: 'OBLIQUE CONE',
      accentHex: '#e2b458',
      borderTint: '#4f8c76',
      seed: 197961,
    }),
    hydrofoil: createEngravedPlacardTexture({
      title: 'HYDROFOIL',
      subtext: 'WATER TRIM',
      accentHex: '#e2b458',
      borderTint: '#488886',
      seed: 197962,
    }),
    blcManifold: createEngravedPlacardTexture({
      title: 'BLC 4-STAGE',
      subtext: 'SUCT MANIFOLD',
      accentHex: '#e0b056',
      borderTint: '#4f8c76',
      seed: 197963,
    }),
    karmanBar: createEngravedPlacardTexture({
      title: 'KARMAN ALT',
      subtext: 'EXO BREAKOUT',
      accentHex: '#e2b458',
      borderTint: '#8c7e4e',
      seed: 197964,
    }),
    chronosBadge: createEngravedPlacardTexture({
      title: 'CHRONOS-X',
      subtext: 'WVR-04 · 1979',
      accentHex: '#e4b85e',
      borderTint: '#4b9278',
      width: 320,
      height: 76,
      seed: 197965,
    }),
  };
}

/**
 * Returns the cached singleton library of procedural cockpit PBR texture maps.
 * Generated once on first cockpit build -> zero per-frame or tier-switch cost.
 */
export function getCockpitPbrMaps(): CockpitPbrLibrary {
  if (!cachedLibrary) {
    cachedLibrary = {
      brushedAluminum: buildBrushedAluminum(),
      stitchedLeather: buildStitchedLeather(),
      walnutVeneer: buildWalnutVeneer(),
      silverLameFabric: buildSilverLameFabric(),
      knurledGrip: buildKnurledGrip(),
      rubberGasket: buildRubberGasket(),
      wingLivery: buildWingLivery(),
      leftConsoleLegend: buildLeftConsoleLegend(),
      rightConsoleLegend: buildRightConsoleLegend(),
      dashDataPlate: buildDashDataPlate(),
      compassDeviationCard: buildCompassDeviationCard(),
      pitchTrimPlacard: buildPitchTrimPlacard(),
      cwpLamps: buildCwpLampLibrary(),
      vhfRadioFaceplate: buildVhfRadioFaceplate(),
      vhfRxLamp: buildVhfRxLamp(),
      leftControlRailPlacard: buildControlRailPlacard([
        { label: 'THR', keys: 'SHIFT' },
        { label: 'TRIM', keys: 'T / G / B' },
        { label: 'FLAP', keys: 'SPC' },
        { label: 'LOOK', keys: 'Z / M' },
      ]),
      rightControlRailPlacard: buildControlRailPlacard([
        { label: 'PITCH/ROLL', keys: 'WASD' },
        { label: 'YAW', keys: 'Q / E' },
        { label: 'LOCK', keys: 'F' },
        { label: 'DISC', keys: 'K' },
        { label: 'SAS', keys: 'H' },
        { label: 'HGR', keys: 'ESC' },
      ]),
      placardRoughnessMap: buildPlacardRoughnessMap(),
      engravedPlacards: buildInstrumentPlacards(),
    };
  }
  return cachedLibrary;
}

/**
 * Disposes every cached procedural cockpit PBR texture (including nested lamp pairs,
 * material map bundles, and engraved placard cache) and resets the singleton so the
 * next `getCockpitPbrMaps()` call regenerates textures cleanly.
 */
export function disposeCockpitPbrMaps(): void {
  const textures = new Set<THREE.Texture>();
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (value instanceof THREE.Texture) {
      textures.add(value);
      return;
    }
    if (value instanceof Map) {
      for (const entry of value.values()) collect(entry);
      return;
    }
    for (const entry of Object.values(value as Record<string, unknown>)) {
      collect(entry);
    }
  };
  if (cachedLibrary) {
    collect(cachedLibrary);
    cachedLibrary = null;
  }
  collect(cachedEngravedPlacards);
  cachedEngravedPlacards.clear();
  for (const tex of textures) {
    tex.dispose();
  }
}
