import { expect, it } from 'vitest';
import { crewApproach } from '../src/campaign/crewLaunch';
import { region } from '../src/campaign/expedition';
import { ChorusFlight } from '../src/sim/chorus';

it.each([['wave', 'velvet_saucer'], ['crosswind', 'stardust']] as const)(
  'keeps the active hull and %s winds together when retrying after queuing %s', (exercise, queued) => {
    const card = new ChorusFlight('practice', 'calibration');
    card.glide.exercise = exercise;
    const field = region('calibration');
    const sol = crewApproach(field, card, 'sol_drifter');
    const next = crewApproach(field, card, queued);
    expect(next.enc.shearLayers).not.toEqual(sol.enc.shearLayers);
    expect(crewApproach(field, card, queued, { tier: 'sol_drifter' })).toEqual(sol);
    expect(crewApproach(field, card, 'sol_drifter', { tier: queued })).toEqual(next);
  },
);
