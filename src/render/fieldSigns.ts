import * as THREE from 'three';
import type { FlightWorld } from '../sim/flightMastery';
import type { LandingDockDef } from '../sim/surface/shoreDocksData';
import { drawServiceCover } from './fieldHatches';

export interface FieldSite {
  name: string;
  instrument: string;
  code: string;
  paint: number;
  signal: number;
  enamel: number;
}

export const fieldSites: Record<FlightWorld, FieldSite> = {
  calibration: {
    name: 'AURELIA', instrument: 'TARN GLACIER  /  ICE PROFILER', code: '79',
    paint: 0xdf512e, signal: 0x90ecff, enamel: 0xf5e8ce,
  },
  twin_mirrors: {
    name: 'PELAGIA', instrument: 'MOTU LAGOON  /  HYDROPHONE', code: '54',
    paint: 0x078e92, signal: 0xffbc51, enamel: 0xffedd1,
  },
  roche_slingshot: {
    name: 'ORION', instrument: 'POLLUX  /  BINARY TRACKER', code: '79',
    paint: 0x9774dc, signal: 0x6feaff, enamel: 0xe7e5ff,
  },
  grand_harmonic: {
    name: 'SAHARA', instrument: 'HELIOS PLAYA  /  WIND POWER', code: 'PR',
    paint: 0xc75028, signal: 0x57e5d4, enamel: 0xffe7b3,
  },
  velvet_shear: {
    name: 'CALYPSO', instrument: 'KARST DELTA  /  MIST COLLECTOR', code: '04',
    paint: 0x287461, signal: 0x98fcb1, enamel: 0xe6d6a2,
  },
  vulcan_caldera: {
    name: 'VULCAN', instrument: 'CALDERA RIM  /  STEAM RETURN', code: '79',
    paint: 0xd65a2c, signal: 0xffb74f, enamel: 0xe4d3b2,
  },
  borealis_fjord: {
    name: 'BOREALIS', instrument: 'FJORD  /  MAGNETOMETER', code: '09',
    paint: 0x1e7690, signal: 0x69f2df, enamel: 0xe8f5fa,
  },
  free_flight: {
    name: 'GAIA', instrument: 'ALPINE DIVIDE  /  AERIAL SURVEY', code: '79',
    paint: 0xe89029, signal: 0xffdd65, enamel: 0xf0e4c7,
  },
};

export const signRects = {
  title: [16, 16, 992, 208],
  badge: [34, 34, 168, 168],
  staff: [16, 240, 160, 544],
  arrow: [192, 240, 512, 144],
  vent: [192, 400, 248, 120],
  latch: [192, 536, 248, 120],
  socket: [456, 400, 112, 128],
  lens: [192, 672, 248, 32],
  hatch: [456, 544, 254, 160],
  web: [192, 720, 272, 64],
  drain: [480, 720, 528, 64],
  metal: [720, 240, 288, 288],
  glass: [726, 544, 282, 160],
  berth1: [16, 800, 340, 96],
  berth2: [372, 800, 340, 96],
  berth3: [16, 912, 340, 96],
  hazard: [372, 912, 192, 46],
  ruler: [372, 970, 192, 38],
  boost: [580, 912, 132, 46],
  skim: [580, 970, 132, 38],
  cell: [736, 800, 272, 128],
  fabric: [736, 944, 272, 64],
  // Keep nonzero UV derivatives even on solid faces. A single UV point can
  // produce undefined anisotropic samples on software WebGL drivers.
  solid: [628, 434, 32, 32],
} as const;
export type SignRect = keyof typeof signRects;
export const berthSigns = ['berth1', 'berth2', 'berth3'] as const;

const dark = '#10212b';
const white = '#f4f1e4';

function insignia(ctx: CanvasRenderingContext2D, world: FlightWorld): void {
  // The same region symbol is struck into the plaque and the vertical gauge.
  ctx.lineWidth = 8;
  ctx.strokeStyle = white;
  ctx.fillStyle = white;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const line = (...xy: number[]) => {
    ctx.beginPath();
    for (let i = 0; i < xy.length; i += 2) ctx.lineTo(xy[i], xy[i + 1]);
    ctx.stroke();
  };
  const circle = (x: number, y: number, r: number) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };
  switch (world) {
    case 'calibration':
      line(-55, 32, -26, -18, -11, 7, 14, -39, 55, 32, -55, 32);
      line(1, -12, 19, -2, 28, -13);
      break;
    case 'twin_mirrors':
      circle(30, -26, 13);
      for (const y of [0, 21, 42]) {
        ctx.beginPath();
        ctx.moveTo(-54, y);
        ctx.bezierCurveTo(-16, y - 39, -7, y + 26, 52, y - 6);
        ctx.stroke();
      }
      break;
    case 'roche_slingshot':
      ctx.rotate(-0.48);
      circle(-24, 0, 14);
      circle(23, 0, 9);
      ctx.beginPath();
      ctx.ellipse(0, 0, 55, 32, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case 'grand_harmonic':
      circle(0, -11, 21);
      line(-50, 27, -12, 13, 21, 24, 55, 12);
      line(-26, 41, 2, 38, 22, 41);
      break;
    case 'velvet_shear':
      line(0, 48, 0, -13);
      for (const s of [-1, 1]) {
        line(0, 34, 40 * s, 8, 48 * s, -20, 0, 9);
        line(0, 0, 18 * s, -24, 0, -48);
      }
      break;
    case 'vulcan_caldera':
      line(-54, 32, -30, 13, -17, -13, 0, -2, 15, -16, 34, 17, 54, 32);
      line(-12, 31, 0, 16, 14, 31);
      line(-4, -23, -15, -47);
      line(11, -31, 24, -47);
      break;
    case 'borealis_fjord':
      for (let i = -3; i <= 3; i++) {
        const y = Math.sin(i) * 25;
        line(i * 15, y - 25, i * 15, y + 25);
      }
      break;
    case 'free_flight':
      ctx.beginPath();
      ctx.arc(0, 0, 44, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(0, 0, 17, 44, 0, 0, Math.PI * 2);
      ctx.stroke();
      line(-46, 0, 46, 0);
      break;
  }
}

/** One mipmapped sheet per world, including the unprinted swatch for solid steel. */
export function buildSignSheet(world: FlightWorld, docks: readonly LandingDockDef[]): THREE.Texture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1024;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const site = fieldSites[world];
  const paint = '#' + site.paint.toString(16).padStart(6, '0');
  const signal = '#' + site.signal.toString(16).padStart(6, '0');
  const box = (x: number, y: number, w: number, h: number, color: string) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };
  const type = (text: string, x: number, y: number, size: number, color: string, max: number) => {
    ctx.font = '900 ' + size + 'px Arial, sans-serif';
    ctx.fillStyle = color;
    ctx.fillText(text, x, y, max);
  };
  const bolts = (w: number, h: number, d = 14) => {
    for (const x of [d, w - d]) for (const y of [d, h - d]) {
      box(x - 6, y - 5, 12, 12, '#0008');
      box(x - 4, y - 4, 8, 7, '#ccd3cf');
      box(x - 3, y - 1, 6, 2, '#18303a');
    }
  };
  const badge = (x: number, y: number, scale: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    insignia(ctx, world);
    ctx.restore();
  };
  let seed = 79;
  function rand(): number {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const tile = (name: SignRect, draw: (w: number, h: number) => void) => {
    const [x, y, w, h] = signRects[name];
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    draw(w, h);
    ctx.globalCompositeOperation = 'source-atop';
    for (let i = 0; i < (w * h) / 340; i++) {
      const v = rand();
      box(rand() * w, i % 3 ? v * h : v ** 3 * 20, 1 + 9 * rand(), 0.5 + rand() * 2,
        i % 4 ? '#11233340' : '#f4ebd965');
    }
    ctx.restore();
  };
  box(584, 392, 128, 144, '#ffffff');
  tile('title', (w, h) => {
    box(0, 0, w, h, dark);
    box(8, 8, w - 16, h - 16, white);
    box(15, 15, 174, 178, paint);
    badge(102, 102, 1.2);
    type(site.name, 218, 131, 134, dark, 598);
    type(site.instrument, 226, 179, 34, dark, 588);
    box(844, 16, 132, 177, dark);
    type(site.code, 856, 130, 89, white, 111);
    box(860, 160, 100, 10, signal);
    bolts(w, h, 23);
  });
  tile('staff', (w, h) => {
    box(0, 0, w, h, dark);
    box(7, 7, w - 14, 154, paint);
    badge(w / 2, 79, 0.97);
    type(site.code, 19, 267, 112, white, 125);
    box(21, 290, 118, 7, signal);
    for (let i = 0; i < 21; i++) {
      box(17, 315 + i * 9, i % 5 ? 26 : 64, 5, white);
    }
    box(118, 315, 22, 187, paint);
    bolts(w, h);
  });
  tile('arrow', () => {
    for (let i = 0; i < 3; i++) {
      const x = 225 + i * 96;
      ctx.beginPath();
      ctx.moveTo(x, 4);
      for (const [dx, dy] of [[55, 4], [120, 72], [55, 140], [0, 140], [63, 72]]) {
        ctx.lineTo(x + dx, dy);
      }
      ctx.closePath();
      ctx.fillStyle = i === 2 ? signal : white;
      ctx.strokeStyle = dark;
      ctx.lineWidth = 8;
      ctx.stroke();
      ctx.fill();
    }
    box(1, 58, 246, 28, dark);
    box(6, 64, 236, 16, white);
  });
  tile('vent', (w, h) => {
    box(0, 0, w, h, '#435560');
    box(5, 5, w - 10, h - 10, dark);
    for (let i = 12; i < h - 12; i += 18) {
      box(28, i, w - 56, 9, '#4a5b62');
      box(28, i, w - 56, 3, '#98a6ac');
      box(28, i + 9, w - 56, 6, '#0c171e');
    }
    box(w / 2, 11, 7, h - 22, dark);
    bolts(w, h);
  });
  tile('latch', (w, h) => {
    box(0, 0, w, h, '#2a3a45');
    box(4, 4, w - 8, h - 8, '#9fadb0');
    box(10, 10, w - 20, h - 20, '#485962');
    ctx.scale(w / 384, h / 184);
    box(26, 25, 99, 86, dark);
    for (let i = 0; i < 5; i++) box(38, 36 + i * 14, 72, 7, i === 2 ? signal : '#869193');
    type('L / ' + site.code, 33, 151, 30, white, 102);
    box(153, 26, 197, 84, '#1c2e39');
    box(167, 43, 166, 32, '#91a2a7');
    box(167, 69, 166, 8, '#62767f');
    for (let i = 0; i < 5; i++) box(157 + i * 39, 133, 27, 12, i === 0 ? signal : dark);
    bolts(384, 184);
  });
  tile('metal', (w, h) => {
    box(0, 0, w, h, '#b5bbbe');
    box(3, 3, w - 6, h - 6, '#f1f0ef');
    box(12, 12, w - 24, h - 24, '#e4e3de');
    for (let i = 0; i < 90; i++) {
      box(4 + rand() * (w - 8), 7, 1 + rand() * 5, 12 + rand() ** 3 * 104, '#59371f09');
    }
    bolts(w, h, 19);
  });
  tile('glass', (w, h) => {
    const sky = ctx.createLinearGradient(0, 0, 4, h);
    sky.addColorStop(0, '#566f7a');
    sky.addColorStop(0.52, '#142330');
    sky.addColorStop(1, '#294859');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    ctx.scale(w / 416, h / 240);
    for (let i = 0; i < 12; i++) box(rand() * 416, 167 + rand() * 37, 8 + rand() * 24, 4, '#a8c5b880');
    ctx.transform(1, 0, -0.54, 1, 0, 0);
    for (const x of [146, 168, 362]) box(x, 0, x === 146 ? 12 : 43, h, '#bed5e11f');
  });
  tile('hazard', (w, h) => {
    box(0, 0, w, h, dark);
    ctx.transform(1, 0, -0.56, 1, 0, 0);
    for (let x = 3; x < w + 24; x += 30) box(x, 2, 15, h - 4, '#fac571');
  });
  tile('ruler', (w, h) => {
    box(0, 0, w, h, dark);
    box(0, 2, w, 4, white);
    for (let i = 0; i < 31; i++) box(5 + i * 6, 8, 2, i % 5 ? 12 : 25, i % 5 ? white : signal);
  });
  berthSigns.forEach((rect, i) => {
    if (!docks[i]) return;
    tile(rect, (w, h) => {
      box(0, 0, w, h, dark);
      box(3, 3, 86, h - 6, paint);
      type(String(i + 1).padStart(2, '0'), 8, 72, 70, white, 76);
      type(site.name, 97, 51, 55, white, 232);
      box(99, 58, 227, 3, signal);
      type(docks[i].name.toUpperCase(), 98, 84, 22, white, 230);
    });
  });
  tile('cell', (w, h) => {
    box(0, 0, w, h, '#a1b0b9');
    for (let x = 4; x < w - 4; x += 33) {
      for (let y = 4; y < h - 4; y += 30) {
        box(x, y, 31, 28, rand() < 0.5 ? '#233756' : '#2f4364');
        box(x + 15, y, 1, 28, '#87a3b2');
      }
    }
  });
  tile('fabric', (w, h) => {
    // Sun-bleached canvas, paired folded hems, stitching and very fine weave.
    const fold = ctx.createLinearGradient(0, 0, 0, h);
    fold.addColorStop(0, '#c2bbb2');
    fold.addColorStop(0.11, '#fcf9f3');
    fold.addColorStop(0.67, '#fffefa');
    fold.addColorStop(1, '#e8e6e2');
    ctx.fillStyle = fold;
    ctx.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 4) box(x, 0, 1, h, '#58402013');
    for (let y = 2; y < h; y += 3) box(0, y, w, 1, '#38322e0f');
    for (const y of [4, h - 5]) {
      box(0, y, w, 1, '#695d4b40');
      for (let x = 0; x < w; x += 7) box(x, y + 1, 4, 1, '#6659434b');
    }
  });
  for (const name of ['boost', 'skim'] as const) {
    tile(name, (w, h) => {
      box(0, 0, w, h, dark);
      box(3, 3, 4, h - 6, signal);
      box(w - 7, 3, 4, h - 6, signal);
      type(name.toUpperCase(), name === 'boost' ? 13 : 22, h * .80, h * .84, white, w - 26);
    });
  }
  tile('hatch', () => drawServiceCover(ctx, world, paint, site.code));
  tile('socket', (w, h) => {
    // Captive recessed lashing ring. Keep the centre dark below the shackle.
    box(0, 0, w, h, dark);
    box(4, 4, w - 8, h - 8, '#829497');
    box(7, 9, w - 14, h - 16, '#45565c');
    box(21, 23, w - 42, h - 46, '#172931');
    ctx.beginPath();
    ctx.arc(w / 2, 59, 24, Math.PI, Math.PI * 2);
    ctx.lineTo(80, 85);
    ctx.lineTo(32, 85);
    ctx.closePath();
    ctx.strokeStyle = '#869497';
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.strokeStyle = '#d5d4ba';
    ctx.lineWidth = 3;
    ctx.stroke();
    box(26, 80, 60, 14, '#72838b');
    box(26, 80, 60, 3, white);
    box(37, 108, 38, 7, paint);
    bolts(w, h, 15);
  });
  tile('drain', (w, h) => {
    const cold = world === 'borealis_fjord' || world === 'calibration';
    const wet = world === 'velvet_shear' || world === 'twin_mirrors';
    box(0, 0, w, h, '#263c42');
    box(3, 3, w - 6, h - 6, wet ? '#967658' : '#72868a');
    box(3, 3, w - 6, 3, '#c4c8b8');
    box(21, 10, w - 42, h - 20, cold ? '#384f5d' : '#192b31');
    for (let i = 0; i < 30; i++) {
      const x = 28 + i * 16;
      box(x, 10, wet ? 7 : 11, h - 20, cold ? '#8297a3' : '#607479');
      box(x, 10, 3, h - 20, '#a7b1a9');
    }
    if (cold) {
      for (const y of [19, 41]) {
        box(21, y, w - 42, 6, '#465968');
        box(21, y, w - 42, 3, '#acc0ca');
      }
    }
    for (const x of [0, 1, 2, 3]) {
      const seam = 12 + x * 168;
      box(seam - 10, 5, 20, h - 9, '#485962');
      box(seam - 8, 5, 16, h - 12, '#839294');
      box(seam - 8, 21, 16, 21, paint);
      for (const y of [12, 51]) {
        box(seam - 4, y - 4, 8, 9, dark);
        box(seam - 2, y - 3, 4, 5, white);
      }
    }
  });
  tile('lens', (w, h) => {
    box(0, 0, w, h, '#1f3038');
    box(3, 3, w - 6, h - 6, '#657983');
    box(11, 4, w - 22, h - 8, dark);
    for (let x = 15; x < w - 16; x += 37) {
      box(x, 6, 34, 20, '#d7e6e8');
      box(x, 9, 34, 11, '#fff');
    }
  });
  tile('web', (w, h) => {
    // Pressed steel truss web with riveted end plates.
    box(0, 0, w, h, dark);
    box(0, 11, w, h - 22, '#2d4249');
    for (let i = 0; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(i * 34, i % 2 ? 53 : 11);
      ctx.lineTo(i * 34 + 34, i % 2 ? 11 : 53);
      ctx.lineWidth = 11;
      ctx.strokeStyle = '#556c72';
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#839596';
      ctx.stroke();
    }
    for (const y of [1, 53]) {
      box(0, y, w, 9, '#72828a');
      box(0, y, w, 3, '#b2b7ae');
    }
    for (const x of [1, w - 20]) box(x, 6, 19, h - 12, paint);
    bolts(w, h, 11);
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'survey_enamel';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  return texture;
}
