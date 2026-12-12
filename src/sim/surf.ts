import { HULL_CLEARANCE } from './depths';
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

export const FLAP_CUE = 'TAP SPACE · SKIP';

// The airborne radar follows the nose and sees the waterline. To clear a
// deliberate low pass, check the actual bed along the track too, including
// a reserve for a receding wave. Probe both tips through a full second.
function deepRun(sim: FluidSimEngine, p: AircraftState) {
  const { pos, vel, wingspan } = p;
  const speed = Math.hypot(vel.x, vel.z);
  if (speed < 30 || vel.y < -11 || vel.y < -.2 * speed) return false;
  const dx = vel.x / speed, dz = vel.z / speed;
  const level = sim.terrain.waterHeightAt(pos.x, pos.z);
  for (let d = 0; d <= speed + 10; d += 10) {
    for (let i = -1; i <= 1; i++) {
      const w = i * wingspan / 2;
      const bed = sim.terrain.heightAt(pos.x + d * dx - w * dz, pos.z + d * dz + w * dx);
      if (level - bed < 18) return false;
    }
  }
  return true;
}

const readings = new WeakMap<AircraftState, { tick: number; result: string }>();

/** Capture a waterline and vertical speed at the same instant. Keep them
 * readable through the skip even as the next face passes under the keel. */
export function surfCue(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, s: SimSignals) {
  const f = p.flight!;
  if (f.medium !== 'air' || !p.aero.overWater || (p.aero.agl ?? Infinity) > 25) c.surfClear = false;
  else if (sim.tickCount % 6 === 0) c.surfClear = deepRun(sim, p);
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
  if (p.tier === 'sol_drifter') {
    if (c.surf === 'trough') return 'TROUGH · NO FLAPS';
    // Predict the moving face along the pilot's current velocity. A late
    // tap leaves room for a 200–300 ms reaction and the flap deployment.
    if (c.surfClear && p.vel.y < -1) {
      const lead = .41;
      const sea = surfaceAt(sim.terrain, p.pos.x + lead * p.vel.x, p.pos.z + lead * p.vel.z, sim.simTime + lead);
      if (p.pos.y + lead * p.vel.y <= sea.height + HULL_CLEARANCE) return FLAP_CUE;
    }
    return 'CREST · WAIT TO TAP';
  }
  return phase + (p.tier === 'velvet_saucer' ? ' · Q/E SLIDE' : ' · DIVE OR SKIP');
}
