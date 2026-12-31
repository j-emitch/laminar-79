import type { FlightWorld } from '../sim/flightMastery';

const dark = '#172a32';
const brass = '#c69862';
const steel = '#93a1a3';
const edge = '#e2e2d3';

/** A service cover for the local instrument. All the moving parts are
 * below the tread, with captive fittings and a stamped inspection tag. */
export function drawServiceCover(
  ctx: CanvasRenderingContext2D, world: FlightWorld, paint: string, code: string,
) {
  const bar = (x: number, y: number, w: number, h: number, fill: string) => {
    ctx.fillStyle = fill;
    ctx.fillRect(x, y, w, h);
  };
  const disk = (x: number, y: number, r: number, fill: string) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  const bolt = (x: number, y: number) => {
    disk(x, y + 1, 6, dark);
    disk(x, y, 4, edge);
    bar(x - 3, y, 6, 2, '#52636a');
  };
  const bevel = (inset: number, fill: string | CanvasGradient) => {
    const a = inset, b = 254 - a, c = 160 - a;
    const r = 16 - a * .41;
    ctx.beginPath();
    ctx.moveTo(a + r, a);
    ctx.lineTo(b - r, a);
    ctx.lineTo(b, a + r);
    ctx.lineTo(b, c - r);
    ctx.lineTo(b - r, c);
    ctx.lineTo(a + r, c);
    ctx.lineTo(a, c - r);
    ctx.lineTo(a, a + r);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  bevel(0, dark);
  bevel(4, steel);
  bevel(7, '#485f67');
  bevel(10, '#738489');
  bevel(12, '#41555c');
  for (const x of [18, 236]) for (const y of [18, 142]) bolt(x, y);
  bar(25, 13, 200, 5, edge);
  bar(31, 14, 125, 5, paint);
  bar(24, 23, 142, 114, dark);
  bar(27, 28, 136, 106, '#263942');
  bar(174, 24, 55, 56, dark);
  bar(177, 27, 49, 49, paint);
  bar(174, 88, 55, 11, dark);
  bar(178, 89, 47, 5, steel);
  bar(178, 89, 47, 2, edge);
  bar(174, 106, 55, 29, edge);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff8df';
  ctx.font = 'bold 33px Arial, sans-serif';
  ctx.fillText(code, 201, 63, 43);
  let tag: string;
  switch (world) {
    case 'calibration':
    case 'twin_mirrors': {
      // Ribbed ice-core plug or perforated bronze acoustic pickup.
      const ice = world === 'calibration';
      tag = ice ? 'CORE' : 'SONAR';
      disk(95, 81, 53, dark);
      disk(95, 79, 51, ice ? steel : brass);
      disk(95, 80, 43, dark);
      if (ice) {
        disk(95, 80, 39, paint);
        disk(95, 80, 31, '#9a4235');
        for (let i = -1; i <= 1; i++) {
          bar(72, 77 + i * 12, 46, 9, dark);
          bar(72, 76 + i * 12, 46, 6, steel);
          bar(72, 76 + i * 12, 46, 2, edge);
        }
      } else {
        for (let i = 0; i < 24; i++) {
          const angle = i * Math.PI / 12;
          disk(95 + 35 * Math.sin(angle), 80 + 35 * Math.cos(angle), 2.7, brass);
        }
        disk(95, 80, 27, brass);
        disk(95, 80, 23, dark);
        disk(95, 80, 18, paint);
        disk(95, 80, 8, dark);
      }
      for (const x of [34, 156]) for (const y of [35, 125]) bolt(x, y);
      break;
    }
    case 'velvet_shear':
    case 'vulcan_caldera': {
      // Copper strainer at the karst piers, ceramic fins at the caldera.
      const mist = world === 'velvet_shear';
      tag = mist ? 'SUMP' : 'STEAM';
      for (let y = 30; y < 130; y += mist ? 15 : 21) {
        bar(30, y + 1, 130, 10, '#111f23');
        bar(30, y, 130, mist ? 6 : 12, mist ? '#699086' : '#ad744e');
        bar(30, y, 130, 3, mist ? '#c7cba0' : edge);
      }
      for (const x of [55, 126]) {
        bar(x + 2, 25, 12, 110, '#182b2bcc');
        bar(x, 25, 10, 106, mist ? brass : steel);
        bar(x, 25, 3, 106, edge);
        for (const y of [35, 122]) bolt(x + 5, y);
      }
      break;
    }
    case 'borealis_fjord': {
      // Recessed heater trace beneath a sealed frost plate.
      tag = 'HEAT';
      bar(29, 28, 132, 103, '#7ea5b0');
      ctx.beginPath();
      ctx.moveTo(37, 42);
      for (let i = 0; i < 4; i++) {
        const x = i % 2 ? 50 : 139, y = 42 + 19 * i;
        ctx.lineTo(x, y);
        ctx.bezierCurveTo(x + (i % 2 ? -15 : 15), y, x + (i % 2 ? -15 : 15), y + 19, x, y + 19);
      }
      ctx.lineTo(151, 118);
      ctx.lineWidth = 12; ctx.strokeStyle = '#335766'; ctx.stroke();
      ctx.lineWidth = 6; ctx.strokeStyle = '#bfe5de'; ctx.stroke();
      disk(37, 42, 6, brass); disk(151, 118, 6, brass);
      break;
    }
    case 'grand_harmonic': {
      tag = 'SOLAR';
      for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) {
        const x = 31 + i * 26, y = 31 + j * 25;
        bar(x, y, 23, 22, (i + j) % 2 ? '#384b6d' : '#364363');
        bar(x + 11, y, 2, 22, '#98959f');
        bar(x, y + 10, 23, 1, '#c8bfa1');
      }
      bar(28, 128, 134, 4, brass);
      break;
    }
    case 'free_flight':
    case 'roche_slingshot': {
      const tow = world === 'free_flight';
      tag = tow ? 'TOW' : 'OPTIC';
      for (const x of [63, 127]) {
        disk(x, 80, 31, steel);
        disk(x, 80, 27, dark);
        disk(x, 80, 20, tow ? '#a76b30' : '#584c79');
        disk(x, 80, 12, dark);
        if (tow) {
          bar(x - 6, 59, 12, 43, brass);
          bar(x - 6, 59, 4, 43, edge);
        } else {
          disk(x - 6, 73, 5, '#76a6c7');
        }
        for (const y of [37, 123]) bolt(x, y);
      }
    }
  }
  ctx.fillStyle = dark;
  ctx.font = 'bold 17px Arial, sans-serif';
  ctx.fillText(tag, 201, 127, 50);
  const sheen = ctx.createLinearGradient(0, 0, 72, 160);
  sheen.addColorStop(0, '#dce5dd45');
  sheen.addColorStop(.55, '#cbdbcd00');
  sheen.addColorStop(1, '#0a181f54');
  bevel(2, sheen);
}
