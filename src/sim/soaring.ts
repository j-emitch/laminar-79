import type { ChorusFlight } from './chorus';
import type { FluidSimEngine } from './engine';
import { kinetic } from './flightEnergy';
import { bodyAxes, vLen, vec3, type Vec3 } from './math';
import type { AircraftState, ShearLayerDef, SimSignals } from './types';

/** The exercise shares its weather with every airfoil, plume and particle.
 * No change to the original Aurelia sortie or solo expedition. */
export function soarApproach(layer: ShearLayerDef) {
  return {
    playerSpawnPos: vec3(0, 238, 15),
    playerSpawnVel: vec3(0, 0, -65),
    shearLayers: [{
      ...layer, upperWind: vec3(3, 0, 9), lowerWind: vec3(0, 0, -5),
      billows: { crestZ: -260, wavelength: 220, peak: 23, depth: 95, span: 120 },
    }],
  };
}

function bearing(v: Vec3) {
  return Math.atan2(v.x, -v.z);
}

function aligned(v: Vec3, start: number) {
  return Math.cos(bearing(v) - start) > Math.cos(4 * Math.PI / 180);
}

/** Signed translational energy in J/kg accumulated only while actually unpowered.
 * Power, impacts, orbital assists or a different airframe end the run. */
export class SoaringLine {
  #pilot?: AircraftState;
  private tick = -1;
  private altitude = 0;
  private heading = 0;
  private track = 0;
  private horizontal = 0;
  private crossed = false;
  private pulled = false;
  private pushed = false;
  private settled = 0;
  wind = 0;
  drag = 0;
  gravity = 0;
  kineticDelta = 0;

  observe(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, signals: SimSignals) {
    const layer = sim.flowField.shearLayers[0];
    const b = p.aero.energyBudget;
    if (!layer || p.flight?.world !== 'calibration' || c.joined) {
      this.#pilot = undefined;
      c.energyCue = '';
      return;
    }
    if (c.soaring) return;
    const unsafe = p.decohered || p.aero.glocActive || p.aero.glocRecovering ||
      (p.aero.blackoutFactor ?? 0) > 0.05 || p.flight.medium !== 'air' ||
      signals.recentTerrainScrape || signals.recentWaterSplash || p.aero.terrainProximityWarn;
    if (!b || b.poweredImpulse > 1e-9 || b.thrust !== 0 || b.moonAssist !== 0 ||
        b.oberthAssist !== 0 || b.constraints !== 0 || p.controls.throttle !== 0 || unsafe) {
      this.#pilot = undefined;
      c.netWork = 0;
      c.energyCue = unsafe ? 'RECOVER' : p.controls.throttleLever ? '0 · CUT POWER' : 'SPOOL DOWN';
      return;
    }
    const { forward, right } = bodyAxes(p.quat);
    const horizontal = kinetic(p.vel) - p.vel.y ** 2 / 2;
    if (this.#pilot !== p || sim.tickCount !== this.tick + 1) {
      this.#pilot = undefined;
      c.netWork = 0;
      if (p.pos.y > layer.altitude - 4 || Math.abs(p.vel.y) > 6 || horizontal < 800) {
        c.energyCue = 'LEVEL BELOW 241 M';
        return;
      }
      this.#pilot = p;
      this.altitude = p.pos.y;
      this.heading = bearing(forward);
      this.track = bearing(p.vel);
      this.horizontal = horizontal;
      this.crossed = this.pushed = this.pulled = false;
      this.settled = this.wind = this.drag = this.gravity = this.kineticDelta = 0;
      this.tick = sim.tickCount;
      return;
    }

    this.tick = sim.tickCount;
    this.wind += b.wind;
    this.drag += b.aerodynamics;
    this.gravity += b.gravity;
    this.kineticDelta += b.kineticDelta;
    c.netWork = this.wind + this.drag;
    const near = p.flowSample.shearProximity > 0.1 && p.flowSample.shearDeltaU > 5;
    if (near && p.pos.y > layer.altitude + 4) this.crossed = true;
    if (!this.crossed && p.controls.pitch > 0.25) this.pulled = true;
    if (this.crossed && p.controls.pitch < -0.25) this.pushed = true;
    const heightError = p.pos.y - this.altitude;
    const earning = this.pulled && this.pushed && near && p.pos.y < layer.altitude - 3 &&
      Math.abs(heightError) < 2.5 && Math.abs(p.vel.y) < 5 && Math.abs(right.y) < 0.25 &&
      aligned(forward, this.heading) && aligned(p.vel, this.track) &&
      !p.aero.isStalled && vLen(p.omega) < 0.6 && Math.abs(p.controls.pitch) < 0.25 &&
      this.drag < 0 && c.netWork > 45 && this.kineticDelta > 30 && horizontal > this.horizontal + 30;
    this.settled = earning ? this.settled + 1 : 0;
    if (this.settled >= 24) {
      c.soaring = true;
      c.energyCue = 'WIND +' + Math.round(c.netWork) + ' J/kg';
    } else if (!this.pulled) {
      c.energyCue = p.pos.z > -185 ? 'GLIDE TO SHEAR' : 'PULL BRIEFLY';
    } else if (!this.crossed || p.flowSample.velocity.y > 6 && !this.pushed) {
      c.energyCue = 'RELEASE · RIDE';
    } else if (!this.pushed) {
      c.energyCue = 'PUSH BRIEFLY';
    } else {
      const net = Math.round(c.netWork / 10) * 10;
      c.energyCue = 'LEVEL ' + Math.round(this.altitude) + 'M ' + (net > 0 ? '+' : '') + net;
    }
  }
}
