import type { ChorusFlight } from './chorus';
import type { CraftSpawnConfig, FluidSimEngine } from './engine';
import { vec3 } from './math';
import { angularFrequency, surfaceAt, SWELLS } from './swell';
import type { AircraftState, SimSignals } from './types';

/** Two takes of one approach, separated by half a dominant wave period.
 * Neutral hands meet a crest on take one and a trough on take two. The
 * flight model stays live, so different inputs can move either contact. */
export const HALF_SWELL_SECONDS = Math.PI / angularFrequency(SWELLS[0]);

export function surfApproach(p: CraftSpawnConfig, waterLevel: number) {
  p.pos = vec3(350, waterLevel + 18, 790);
  p.vel = vec3(0, -9, -67);
  p.autoTrim = true;
}

const readings = new WeakMap<AircraftState, { tick: number; result: string }>();

/** Capture a waterline and vertical speed at the same instant. Keep them
 * readable through the skip even as the next face passes under the keel. */
export function surfCue(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, s: SimSignals) {
  const f = p.flight!;
  if (s.recentTerrainScrape || p.decohered) readings.delete(p);
  if (f.medium !== 'air') {
    readings.delete(p);
    if (f.depthM > 12 || (f.bottomClearanceM ?? 30) < 12) return 'PULL UP · CLEAR BED';
    if (f.medium === 'entering') return 'EASE OFF · GLIDE';
    return p.tier === 'stardust' ? 'PULL UP · N FOR SPEED' : 'PULL UP · SPACE';
  }
  if (s.recentWaterSplash) {
    const sea = surfaceAt(sim.terrain, p.pos.x, p.pos.z, sim.simTime);
    const height = sea.height - sim.terrain.waterHeightAt(p.pos.x, p.pos.z);
    const signed = (v: number) => (v >= 0 ? '+' : '') + v.toFixed(1);
    readings.set(p, {
      tick: sim.tickCount,
      result: `SEA ${signed(height)}M · ${signed(p.vel.y)}M/S`,
    });
  }
  const reading = readings.get(p);
  if (reading && sim.tickCount - reading.tick < 360) return reading.result;
  if (!p.aero.overWater) return 'RETURN TO SEA';
  if (reading) return 'DIVE OR SKIP AGAIN';
  const phase = c.surf === 'crest' ? 'CREST' : 'TROUGH';
  const technique = p.tier === 'sol_drifter' ? 'SPACE FLAPS' :
    p.tier === 'velvet_saucer' ? 'Q/E SLIDE' : 'DIVE OR SKIP';
  return phase + ' · ' + technique;
}
