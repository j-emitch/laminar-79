import { FLIGHT_WORLDS, type FlightWorld } from '../sim/flightMastery';
import type { ChorusFlight } from '../sim/chorus';

const exercises: Record<FlightWorld, string> = {
  calibration: 'Aurelia · Soar', twin_mirrors: 'Pelagia · Dive', roche_slingshot: 'Orion · Match',
  grand_harmonic: 'Sahara · Lift', velvet_shear: 'Calypso · Lead', free_flight: 'Gaia · Return',
};

export function chorusBoard(active?: ChorusFlight): string {
  return `<section class="expedition" aria-label="Chorus practice">
    <div class="card-kicker">CHORUS-01 &nbsp; // &nbsp; FLIGHT SCHOOL</div>
    <h3>Bring Chorus Home</h3>
    <p>Try Sahara first. Watch Velvet in the mirror. Ease one wingspan sideways to offer lift.
      Press R for a bearing. Each exercise starts a separate practice flight.</p>
    <div class="expedition-header">
    ${FLIGHT_WORLDS.map(w => `<button type="button" class="btn-small ${w === (active?.start ?? 'grand_harmonic') ? 'gold' : ''}"
      data-practice="${w}">${exercises[w]}</button>`).join('')}
    <button type="button" class="btn-small" data-crosswind>Aurelia · Crosswind</button>
    <button type="button" class="btn-small" data-ridge>Aurelia · Lift Chain</button>
    <button type="button" class="btn-small" data-column>Sahara · Sun Column</button>
    </div>
    <p>Soar rides the glacier wave. Crosswind is a rolling turn in a fast jet for Sol or Stardust.
      Link slope lift and two thermals over the observatory. In Sun Column, gain 55 m in desert lift and
      level out with 75% of your speed. Cut power at launch with 0 for these glides.</p></section>`;
}
