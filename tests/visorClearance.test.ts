import { expect, it } from 'vitest';
import { ChorusFlight } from '../src/sim/chorus';
import { createFlight } from '../src/sim/flightMastery';
import { crosswindVisor, pitchLadderTop } from '../src/render/hud';

it.each([[960, 540, 12], [1280, 720, 12.8], [1920, 1080, 16], [2560, 1080, 16]])(
  'keeps the pitch ladder clear of a two-line arrival call at %i × %i',
  (width, height, font) => {
    const top = pitchLadderTop(width, height, true);
    expect(top).toBeGreaterThan(height * (height >= 680 ? 0.31 : 0.295) + 2.5 * font);
    expect(top).toBeLessThan(height * 0.36);
    expect(pitchLadderTop(width, height, false)).toBe(Math.max(188, Math.round(height * 0.245)));
  },
);

it('keeps small-screen bank, countdown and signed work together only for Crosswind', () => {
  const f = createFlight();
  const c = f.chorus = new ChorusFlight('practice', 'calibration');
  c.glide.exercise = 'crosswind';
  c.energyCue = 'ROLL + PULL';
  c.glide.target = '[7] BANK 50/90° −.24s';
  c.glide.receipt = 'H+473 V-1 D-321 J/kg';
  const cue = '[7] ROLL + PULL';
  expect(crosswindVisor(cue, 1024, f)).toBe(cue + ' · BANK 50/90° −.24s\nH+473 V-1 D-321 J/kg');
  expect(crosswindVisor(cue, 1280, f)).toBe(cue);
  c.glide.target = 'LAST · ENTRY';
  c.energyCue = 'RESET';
  expect(crosswindVisor('RESET', 960, f)).toBe('RESET\nLAST · H+473 V-1 D-321 J/kg');
  c.glide.exercise = 'wave';
  expect(crosswindVisor('PULL', 1024, f)).toBe('PULL');
  c.glide.exercise = 'crosswind';
  c.joined = true;
  expect(crosswindVisor('HOME', 1024, f)).toBe('HOME');
});
