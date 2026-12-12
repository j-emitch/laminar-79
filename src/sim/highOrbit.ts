import { GravityField, type OrbitingBodyDef, type PlanetarySystemDef } from './gravity';
import type { CraftSpawnConfig } from './engine';
import { bodyAxes, clamp, vAddScaled, vDot, vec3, vLen, vLenSq, vNorm, vSub, type Vec3 } from './math';
import { verticalTrim } from './passage';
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
  /** Signed lateral impulse of this craft in the current cockpit frame, m/s. */
  playerBend: number;
  /** Differential gravity impulse for relative steering, world frame. */
  gravityDrift: Vec3;
}

/** The simulated hull contacts the moon 8 m above its visible surface. */
export const ORBIT_CLEARANCE = 8;
export const VELVET_JET_GAIN = 1.8;

export function velvetClimb(height: number): number {
  return clamp((1400 - height) * 0.25, 0, 24);
}

const plots = new WeakMap<PlanetarySystemDef, GravityField>();

const dt = 1 / 120;

function advance(pos: Vec3, vel: Vec3, gravity: Vec3, trim: number): void {
  vel.x += gravity.x * dt;
  vel.y += (gravity.y + trim) * dt;
  vel.z += gravity.z * dt;
  pos.x += vel.x * dt;
  pos.y += vel.y * dt;
  pos.z += vel.z * dt;
}

/** Forecast a trim-supported coast through moving gravitational fields.
 * The pilot's controls may immediately change it. Integrate on a separate
 * orbit clock, never advance the live moons or award a simulated pass. */
export function plotApproach(out: Prediction, live: GravityField, time: number, p: AircraftState, w: AircraftState): void {
  let field = plots.get(live.system);
  if (!field) {
    field = new GravityField(live.system);
    plots.set(live.system, field);
  }
  const lyra = field.bodies.find(b => b.id === LYRA.id);
  const { right } = bodyAxes(p.quat);
  field.step(time);
  const pv = { ...p.vel }, wv = { ...w.vel }, pp = { ...p.pos }, wp = { ...w.pos };
  out.missM = vLen(vSub(wp, pp));
  out.interceptSec = 0;
  out.lyraClearance = Infinity;
  out.lyraIn = 0;
  out.gravityDrift = vec3();
  out.playerBend = 0;
  // Resolve both trim controllers and closest approaches at flight rate.
  // Amortize smooth gravity over short arcs. As in the live integrator,
  // each moon advances before the force sample and the craft moves after.
  const horizon = 12 * 120;
  for (let i = 0; i < horizon;) {
    const near = lyra && Math.min(vLenSq(vSub(pp, lyra.pos)), vLenSq(vSub(wp, lyra.pos)))
      < (3 * lyra.periapsisShellRadius) ** 2;
    const ticks = Math.min(horizon - i, near ? 6 : 24);
    const midpoint = (ticks + 1) * dt / 2;
    field.step(time + i * dt + midpoint);
    const gp = field.sample(vAddScaled(pp, pv, midpoint - dt)).accel;
    const gw = field.sample(vAddScaled(wp, wv, midpoint - dt)).accel;
    gp.y += field.system.surfaceGravity;
    gw.y += field.system.surfaceGravity;
    let flown = ticks;
    for (let j = 1; j <= ticks; ++j) {
      ++i;
      advance(pp, pv, gp, verticalTrim(pv.y));
      advance(wp, wv, gw, clamp((velvetClimb(wp.y) - wv.y) * VELVET_JET_GAIN, -12, 12));
      const miss2 = vLenSq(vSub(pp, wp));
      if (miss2 < out.missM * out.missM) {
        out.missM = Math.sqrt(miss2);
        out.interceptSec = i * dt;
      }
      if (lyra) {
        const offset = vSub(pp, vAddScaled(lyra.pos, lyra.vel, j * dt - midpoint));
        const gap = vLen(offset) - lyra.radius;
        if (gap >= out.lyraClearance) continue;
        out.lyraClearance = gap;
        out.lyraIn = i * dt;
        if (gap < ORBIT_CLEARANCE) {
          const track = vNorm(vSub(pv, lyra.vel));
          out.lyraEscape = vAddScaled(offset, track, -vDot(offset, track));
          // Stop at the first contact tick.
          flown = j;
          break;
        }
      }
    }
    // Trim is powered. Do not count its impulse as a gravity bend.
    out.playerBend += vDot(gp, right) * flown * dt;
    out.gravityDrift = vAddScaled(out.gravityDrift, vSub(gw, gp), flown * dt);
    if (out.lyraClearance < ORBIT_CLEARANCE) break;
  }
}
