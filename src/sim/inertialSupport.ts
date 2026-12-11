import { supportRating, type FlightState } from './flightMastery';
import { clamp } from './math';
import { ULTRA_G_DRAIN_THRESHOLD } from './pilotPhysiology';

// Six excess g-seconds buys 0.8 seconds at 15 g. The last fifth fades out
// so a pilot can feel support weakening before full load returns.
const EXCESS_G_SECONDS = 6;
const RECHARGE_SECONDS = 4;
const CONTACT_DECAY_SECONDS = 0.18;
const MAX_CONTACT_G = 8;

/** The cradle affects the pilot only. Over-rating load passes straight through. */
export function stepInertialSupport(flight: FlightState, hullG: number, dt: number, impactG = 0): void {
  // The solver resolves a skip or wall strike in one tick. Spread only that
  // impulse through the seat suspension. Sustained manoeuvre loads pass unchanged.
  const previous = flight.seatShockG ?? 0;
  if (previous || impactG) {
    const decay = Math.exp(-dt / CONTACT_DECAY_SECONDS);
    const shock = previous * decay + impactG * (1 - decay);
    flight.seatShockG = dt > 0 && Math.abs(shock) > 0.001 ? clamp(shock, -MAX_CONTACT_G, MAX_CONTACT_G) : 0;
  }
  const seatG = hullG - impactG + (flight.seatShockG ?? 0);
  const rating = supportRating(flight.chart);
  const reserve = Number.isFinite(flight.reserve) ? clamp(flight.reserve, 0, 1) : 0;
  const excess = Math.max(0, seatG - ULTRA_G_DRAIN_THRESHOLD);
  const relief = Math.min(excess, rating - ULTRA_G_DRAIN_THRESHOLD);
  flight.hullG = hullG;
  flight.pilotG = seatG - relief * Math.min(1, reserve / 0.2);

  // Recharge fully at 0..1 g and taper to zero at −1 or +2.5 g.
  // Pushing over into negative load cannot sustain a series of hard pulls.
  const unload = clamp(Math.min(1 + seatG, (2.5 - seatG) / 1.5), 0, 1);
  flight.reserve = clamp(reserve + dt * (unload / RECHARGE_SECONDS - excess / EXCESS_G_SECONDS), 0, 1);
}
