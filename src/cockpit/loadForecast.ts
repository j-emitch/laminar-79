import { FIXED_DT } from '../sim/engine';
import { stepInertialSupport } from '../sim/inertialSupport';
import { clamp } from '../sim/math';
import { ULTRA_G_DRAIN_THRESHOLD } from '../sim/pilotPhysiology';
import type { Instruments } from './flightInstruments';

// Both the painted scale and the shorter seat needle use this sweep.
export function seatDialDegrees(seat: number): number {
  return -130 + (clamp(seat, -16, 16) + 16) * 260 / 32;
}

// Conditional, never a trajectory prediction. A contact spike cannot be
// sustained. Only project a steady pull while the cradle is spending reserve.
export function seatIfHeld(data: Instruments): number | null {
  const { flight, hull, reserve } = data;
  if (!flight || reserve === null || hull <= ULTRA_G_DRAIN_THRESHOLD ||
      flight.seatShockG || data.blackout || data.recovering || data.wet) return null;
  const projection = { ...flight };
  // With constant hull load and no contact, reserve drain is linear. Advance
  // to the last tick first because that tick consumes its starting reserve.
  stepInertialSupport(projection, hull, 0.5 - FIXED_DT);
  stepInertialSupport(projection, hull, FIXED_DT);
  return projection.pilotG;
}
