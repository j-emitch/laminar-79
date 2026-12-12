import { GravityField, type OrbitingBodyDef } from './gravity';
import type { CraftSpawnConfig } from './engine';
import { vAddScaled, vDot, vec3, vLen, vNorm, vSub, type Vec3 } from './math';
import type { AircraftState } from './types';

/** An optional outer shepherd for the rescue corridor. From the centreline
 * the entire Hill sphere passes to starboard. The existing binary and
 * qualification charts are unchanged. */
export const LYRA: OrbitingBodyDef = {
  id: 'lyra_79', name: 'Lyra', appearance: 'calypso_violet',
  radius: 36, mu: 1.2e5, softeningRadius: 44,
  orbitCenter: vec3(254, 1550, -460), orbitRadius: 24,
  orbitSpeed: 0.54, orbitPhase: -0.8, orbitTilt: 0.18,
  hasRings: true, ringInnerRatio: 1.24, ringOuterRatio: 1.65,
  primaryColor: 0x9670ed, atmosphereColor: 0x52fcfe, ringColor: 0xffc767,
  periapsisShellRadius: 90,
};

/** Aim both pilots through Lyra's field on different incoming tracks.
 * Neither receives a special controller or a scripted impulse. */
export function lyraApproach(player: CraftSpawnConfig, wing: CraftSpawnConfig): void {
  player.pos.x = 85;
  wing.pos = vec3(130, 1610, 135);
  wing.vel = vec3(2, 0, -64);
}

export interface Prediction {
  missM: number;
  interceptSec: number;
  lyraClearance: number;
  lyraIn: number;
  lyraEscape: Vec3;
  gravityDrift: Vec3;
}

const plots = new WeakMap<GravityField, GravityField>();

/** Forecast a trim-supported coast through moving gravitational fields.
 * The pilot's controls may immediately change it. Integrate on a separate
 * orbit clock, never advance the live moons or award a simulated pass. */
export function plotApproach(out: Prediction, live: GravityField, time: number, p: AircraftState, w: AircraftState): void {
  let field = plots.get(live);
  if (!field || field.system.planetName !== live.system.planetName ||
      field.bodies.length !== live.bodies.length) {
    field = new GravityField(live.system);
    plots.set(live, field);
  }
  const lyra = field.bodies.find(b => b.id === LYRA.id);
  let pv = p.vel, wv = w.vel, pp = p.pos, wp = w.pos;
  out.missM = vLen(vSub(wp, pp));
  out.interceptSec = 0;
  out.lyraClearance = Infinity;
  out.lyraIn = 0;
  const dt = 0.2;
  for (let i = 1; i <= 60; i++) {
    field.step(time + (i - 0.5) * dt);
    const gp = field.sample(vAddScaled(pp, pv, dt / 2)).accel;
    const gw = field.sample(vAddScaled(wp, wv, dt / 2)).accel;
    gp.y += field.system.surfaceGravity;
    gw.y += field.system.surfaceGravity;
    pp = vAddScaled(pp, vAddScaled(pv, gp, dt / 2), dt);
    wp = vAddScaled(wp, vAddScaled(wv, gw, dt / 2), dt);
    pv = vAddScaled(pv, gp, dt);
    wv = vAddScaled(wv, gw, dt);
    const miss = vLen(vSub(pp, wp));
    if (miss < out.missM) {
      out.missM = miss;
      out.interceptSec = i * dt;
    }
    if (lyra) {
      const offset = vSub(pp, vAddScaled(lyra.pos, lyra.vel, dt / 2));
      const gap = vLen(offset) - lyra.radius;
      if (gap < out.lyraClearance) {
        out.lyraClearance = gap;
        out.lyraIn = i * dt;
        if (gap < 8) {
          // Remove the along-track component even when the projected
          // collision truncates the path before closest approach.
          const track = vNorm(vSub(pv, lyra.vel));
          out.lyraEscape = vAddScaled(offset, track, -vDot(offset, track));
        }
      }
      // A collision invalidates the rest of the coast forecast.
      if (gap < 0) break;
    }
  }
  out.gravityDrift = vSub(vSub(wv, w.vel), vSub(pv, p.vel));
}
