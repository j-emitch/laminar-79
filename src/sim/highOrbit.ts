import { GravityField, type OrbitingBodyDef, type PlanetarySystemDef } from './gravity';
import type { CraftSpawnConfig } from './engine';
import { spoolThrottle } from './controlLaw';
import { bodyAxes, clamp, vAdd, vAddScaled, vDot, vec3, vLen, vLenSq, vNorm, vScale, vSub, type Vec3 } from './math';
import { breakawayAim, rimSweep, type Breakaway } from './orbitalContact';
import { applyCeilingReturn, cruiseJets, SPACE_ALTITUDE, translationJets, verticalTrim } from './passage';
import { stepPropulsionAndBoost, type PropulsionInput } from './propulsion';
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
  horizonSec: number;
  missM: number;
  interceptSec: number;
  rimEscape?: Vec3;
  lyraClearance: number;
  lyraIn: number;
  wingHitIn?: number;
  lyraEscape: Vec3;
  /** Signed lateral impulse of this craft in the current cockpit frame, m/s. */
  playerBend: number;
  /** Differential gravity impulse for relative steering, world frame. */
  gravityDrift: Vec3;
}

/** The simulated hull contacts the moon 8 m above its visible surface. */
export const ORBIT_CLEARANCE = 8;
const VELVET_JET_GAIN = 1.8;

export function velvetJets(axes: ReturnType<typeof bodyAxes>, desired: Vec3, velocity: Vec3): Vec3 {
  const accel = vScale(vSub(desired, velocity), VELVET_JET_GAIN);
  return vec3(vDot(accel, axes.right) / 12, vDot(accel, axes.up) / 12, vDot(accel, axes.forward) / 16);
}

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
  applyCeilingReturn(pos.y, vel, dt);
}

/** Hold the present attitude and lever, or centre the translation stick
 * while SPACE is engaged. Drive and gravity run on private copies. */
export function plotApproach(out: Prediction, live: GravityField, time: number, p: AircraftState,
  w: AircraftState, jets: boolean, move?: Breakaway): void {
  let field = plots.get(live.system);
  if (!field) {
    field = new GravityField(live.system);
    plots.set(live.system, field);
  }
  const lyra = field.bodies.find(b => b.id === LYRA.id);
  const { right, forward } = bodyAxes(p.quat);
  const wingAxes = bodyAxes(w.quat);
  let throttle = p.controls.throttle;
  const lever = p.controls.throttleLever ?? throttle;
  const boost = !jets && p._propulsion && (p.controls.boostRequested || p._propulsion.boostLevel > 0)
    ? { ...p._propulsion } : undefined;
  const request: PropulsionInput = {
    dt, tier: p.tier, boostRequested: !!p.controls.boostRequested, throttleLever: lever,
    signature: 0, airspeed: 0, gLoad: 0, bankAbsRad: 0, isStalled: false, decohered: false,
    laminarFlowScore: 0, soarBoostPulse: 0, groundEffectFactor: 0, ridgeLift: 0,
    inPeriapsisZone: false, slingshotPulse: 0,
  };
  field.step(time);
  const pv = { ...p.vel }, wv = { ...w.vel }, pp = { ...p.pos }, wp = { ...w.pos };
  const pilot = { pos: pp, vel: pv, wingspan: p.wingspan };
  const wing = { pos: wp, vel: wv, wingspan: w.wingspan };
  out.rimEscape = undefined;
  out.missM = vLen(vSub(wp, pp));
  out.interceptSec = 0;
  out.lyraClearance = Infinity;
  out.lyraIn = 0;
  out.wingHitIn = undefined;
  out.gravityDrift = vec3();
  // Resolve both trim controllers and closest approaches at flight rate.
  // Amortize smooth gravity over short arcs. As in the live integrator,
  // each moon advances before the force sample and the craft moves after.
  const horizon = 12 * 120;
  out.horizonSec = horizon * dt;
  for (let i = 0; i < horizon;) {
    const near = lyra && Math.min(vLenSq(vSub(pp, lyra.pos)), vLenSq(vSub(wp, lyra.pos)))
      < (3 * lyra.periapsisShellRadius) ** 2;
    const ticks = Math.min(horizon - i, near ? 6 : 24);
    const midpoint = (ticks + 1) * dt / 2;
    field.step(time + i * dt + midpoint);
    const sample = field.sample(vAddScaled(pp, pv, midpoint - dt));
    const gp = sample.accel;
    const gw = field.sample(vAddScaled(wp, wv, midpoint - dt)).accel;
    const g = field.system.surfaceGravity;
    let flown = ticks;
    for (let j = 1; j <= ticks; ++j) {
      // Just as in flight, sweep both rims before the next force step.
      // There is no usable trajectory past a strike or its rebound.
      const hit = rimSweep(pilot, wing, dt);
      if (hit) {
        out.horizonSec = out.interceptSec = i * dt + hit.time;
        out.missM = vLen(vAddScaled(hit.offset, hit.relative, hit.time));
        // Project the pilot onto the line normal to the encounter.
        // A head-on tie takes the port side of Velvet's sidestep.
        const track = vNorm(hit.relative);
        const exit = vSub(vScale(track, vDot(hit.offset, track)), hit.offset);
        const port = vec3(-track.z, 0, track.x);
        out.rimEscape = vLenSq(exit) > 0.01 ? exit : vLenSq(port) > 0.01 ? port : vec3(-1, 0, 0);
        flown = j - 1;
        break;
      }
      ++i;
      if (jets) {
        advance(pp, pv, gp, g + verticalTrim(pv.y));
      } else {
        if (boost) {
          request.airspeed = vLen(pv);
          request.inPeriapsisZone = sample.inPeriapsisSlingshotZone;
          request.tidalSaddleFactor = sample.tidalSaddleFactor;
          stepPropulsionAndBoost(boost, request);
        }
        throttle = spoolThrottle(throttle, lever, dt);
        const power = throttle + (boost?.boostThrustFraction ?? 0);
        advance(pp, pv, vAdd(gp, cruiseJets(pv, forward, power, g)), 0);
      }
      const climb = velvetClimb(wp.y);
      if (move) {
        // The burn has already begun. Model the remaining sidestep,
        // counterthrust and release at the present attitude.
        const aim = breakawayAim(move, move.ticks + i - 1, vec3(wv.x, climb, wv.z));
        const command = velvetJets(wingAxes, aim, wv);
        const thrust = translationJets(wingAxes, command, wv.y, false);
        advance(wp, wv, vAdd(gw, thrust), g);
      } else {
        advance(wp, wv, gw, g + clamp((climb - wv.y) * VELVET_JET_GAIN, -12, 12));
      }
      const miss2 = vLenSq(vSub(pp, wp));
      if (miss2 < out.missM * out.missM) {
        out.missM = Math.sqrt(miss2);
        out.interceptSec = i * dt;
      }
      if (Math.min(pp.y, wp.y) < SPACE_ALTITUDE) {
        // The prediction ends where atmospheric control takes over.
        flown = j;
        break;
      }
      if (lyra) {
        const moon = vAddScaled(lyra.pos, lyra.vel, j * dt - midpoint);
        const offset = vSub(pp, moon);
        const gap = vLen(offset) - lyra.radius;
        if (gap < out.lyraClearance) {
          out.lyraClearance = gap;
          out.lyraIn = i * dt;
        }
        // A rebound by either pilot invalidates the relative track.
        // Keep our own escape vector separate from the wing warning.
        if (gap < ORBIT_CLEARANCE) {
          const track = vNorm(vSub(pv, lyra.vel));
          out.lyraEscape = vAddScaled(offset, track, -vDot(offset, track));
        } else if (vLenSq(vSub(wp, moon)) < (lyra.radius + ORBIT_CLEARANCE) ** 2) {
          out.wingHitIn = i * dt;
        } else continue;
        flown = j;
        break;
      }
    }
    // Keep the pure differential gravitational impulse for relative
    // guidance. The pilot sees their own net turn after drive damping.
    out.gravityDrift = vAddScaled(out.gravityDrift, vSub(gw, gp), flown * dt);
    if (out.rimEscape) break;
    if (out.wingHitIn !== undefined || out.lyraClearance < ORBIT_CLEARANCE || Math.min(pp.y, wp.y) < SPACE_ALTITUDE) {
      out.horizonSec = i * dt;
      break;
    }
  }
  out.playerBend = vDot(vSub(pv, p.vel), right);
}
