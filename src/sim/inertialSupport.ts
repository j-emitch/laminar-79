import { supportRating, type FlightState } from './flightMastery';
import { clamp } from './math';
import { ULTRA_G_DRAIN_THRESHOLD } from './pilotPhysiology';

// Six excess g-seconds buys 0.8 seconds at 15 g. The last fifth fades out
// so a pilot can feel support weakening before full load returns.
const EXCESS_G_SECONDS = 6;
const RECHARGE_SECONDS = 4;

/** The cradle affects the pilot only. Over-rating load passes straight through. */
export function stepInertialSupport(flight: FlightState, hullG: number, dt: number): void {
  const rating = supportRating(flight.chart);
  const reserve = Number.isFinite(flight.reserve) ? clamp(flight.reserve, 0, 1) : 0;
  const excess = Math.max(0, hullG - ULTRA_G_DRAIN_THRESHOLD);
  const relief = Math.min(excess, rating - ULTRA_G_DRAIN_THRESHOLD);
  flight.hullG = hullG;
  flight.pilotG = hullG - relief * Math.min(1, reserve / 0.2);

  // Exposure taxes the same reservoir at every rating. No recharge in a
  // loaded turn or during a negative-g push. Boost has its own capacitor.
  const unload = clamp((2.5 - Math.abs(hullG)) / 1.5, 0, 1);
  flight.reserve = clamp(reserve + dt * (unload / RECHARGE_SECONDS - excess / EXCESS_G_SECONDS), 0, 1);
}
