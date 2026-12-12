import type { ChorusFlight } from './chorus';
import type { FluidSimEngine } from './engine';
import { SunColumn } from './sunColumn';
import { LiftChain } from './liftChain';
import { kinetic } from './flightEnergy';
import { bodyAxes, vLen, vec3, type Vec3 } from './math';
import type { AircraftState, CraftTierId, ShearLayerDef, SimSignals } from './types';

/** The exercise shares its weather with every airfoil, plume and particle.
 * No change to the original Aurelia sortie or solo expedition. */
export function soarApproach(layer: ShearLayerDef, tier: CraftTierId = 'sol_drifter') {
  // The low-aspect disc needs the steeper, shorter wave above the tarn.
  if (tier === 'velvet_saucer') return {
    playerSpawnPos: vec3(0, 246, 15),
    playerSpawnVel: vec3(0, 0, -65),
    shearLayers: [{
      ...layer, upperWind: vec3(3, 0, -54), lowerWind: vec3(0, 0, -5),
      billows: { crestZ: -234, wavelength: 116, peak: 38, depth: 50, span: 120 },
    }],
  };
  return {
    playerSpawnPos: vec3(0, 238, 15),
    playerSpawnVel: vec3(0, 0, -65),
    shearLayers: [{
      ...layer, upperWind: vec3(3, 0, 9), lowerWind: vec3(0, 0, -5),
      billows: { crestZ: -260, wavelength: 220, peak: 23, depth: 95, span: 120 },
    }],
  };
}

/** An eastbound glacial jet over still air. Two weather presets keep the
 * different roll periods and wing loadings within the training envelope. */
export function crosswindApproach(layer: ShearLayerDef, tier: CraftTierId) {
  return {
    playerSpawnPos: vec3(0, 238, 15),
    playerSpawnVel: vec3(0, 0, -73),
    shearLayers: [{
      ...layer, centerZ: -350, thickness: 3.5, billows: undefined,
      upperWind: tier === 'stardust' ? vec3(42, 0, -10) : vec3(58, 0, -12),
      lowerWind: vec3(),
    }],
  };
}

function bearing(v: Vec3) {
  return Math.atan2(v.x, -v.z);
}

function angleError(v: Vec3, reference: number) {
  const delta = bearing(v) - reference;
  return Math.atan2(Math.sin(delta), Math.cos(delta)) * 180 / Math.PI;
}

/** Use the live shaped axes, including any residual spring return. */
function activeControl(p: AircraftState): string {
  const { pitch, roll, yaw, trimRateDir, signature, boostRequested } = p.controls;
  if (Math.abs(yaw) >= 0.25) return 'RUDDER';
  if (Math.abs(roll) >= 0.25) return 'ROLL';
  if (Math.abs(pitch) >= 0.25) return 'PITCH';
  if (trimRateDir) return 'TRIM';
  if (signature >= 0.25) return 'SPACE';
  if (boostRequested) return 'BOOST';
  return '';
}

function turnAdvice(label: string, error: number): string {
  return label + (error > 0 ? ' LEFT ' : ' RIGHT ') + Math.round(Math.abs(error)) + '°';
}

function signedWork(value: number) {
  const net = Math.round(value / 10) * 10;
  return (net > 0 ? '+' : '') + net;
}

/** The calls anticipate each phase. Timing comes from measured flight
 * geometry, never a replay, and the pilot must manage all three axes. */
function rollCue(p: AircraftState, net: number, crossed: boolean, altitude: number) {
  const fast = p.tier === 'stardust';
  const { right, up } = bodyAxes(p.quat);
  const bank = Math.atan2(-right.y, up.y) * 180 / Math.PI;
  const height = p.pos.y - altitude;
  if (!crossed) {
    if (p.pos.z > -172) return 'READY · PULL';
    if (height < 0.4 && p.vel.y < (fast ? 1 : 4)) return fast ? 'TAP PULL 0.1s' : 'PULL 0.5s';
    if (bank < (fast ? 42 : 20)) return 'ROLL RIGHT · HOLD';
    return fast ? 'ROLL · PULL 0.6s' : 'ROLL · PULL 0.9s';
  }
  const work = signedWork(net);
  if (height > 7 && p.vel.y > 0 && bank > 0 && bank < (fast ? 135 : 115)) {
    return fast ? 'ROLL · PULL 0.6s' : 'ROLL · PULL 0.9s';
  }
  if (Math.abs(bank) > (fast ? 157 : 117) || height > 10 && p.vel.y > 0) return 'ROLL RIGHT ' + work;
  if (height > (fast ? 5 : 8)) return 'RELEASE ' + work;
  if (p.vel.y < -9) return fast ? 'TAP PULL 0.13s' : 'LEFT + PULL 0.36s';
  if (!fast && p.vel.y < -0.45 && bank < -25) return 'RELEASE ' + work;
  if (bank < -25) return 'TAP RIGHT ' + work;
  return 'LEVEL ' + Math.round(altitude) + 'M ' + work;
}

function exitCue(p: AircraftState, gain: boolean, heading: number, track: number,
    bank: number, height: number, control: string) {
  if (p.aero.isStalled) return 'UNLOAD';
  if (Math.abs(bank) > 26) return turnAdvice('ROLL', bank);
  if (Math.abs(p.vel.y) > 7) return p.vel.y < 0 ? 'CHECK SINK' : 'EASE DOWN';
  if (Math.abs(track) >= 4) return turnAdvice('TRK', track);
  if (control) return 'RELEASE ' + control;
  if (Math.abs(heading) >= 4) {
    // The fins can still be bringing the nose back toward the ground track.
    // If the bearing error is shrinking, let the yaw settle before steering.
    const { forward, right, up } = bodyAxes(p.quat);
    const dx = p.omega.x * up.x - p.omega.y * right.x;
    const dz = p.omega.x * up.z - p.omega.y * right.z;
    const rate = forward.x * dz - forward.z * dx;
    return Math.sign(heading) * rate < -0.04
      ? 'HDG SETTLING ' + Math.round(Math.abs(heading)) + '°' : turnAdvice('HDG', heading);
  }
  if (Math.abs(height) >= 2.5) return (height < 0 ? 'CLIMB ' : 'DESCEND ') + Math.round(Math.abs(height)) + 'M';
  if (Math.abs(bank) > 14.5) return Math.sign(bank) * p.omega.z > 0.04 ? 'LEVELING' : turnAdvice('ROLL', bank);
  if (Math.abs(p.vel.y) >= 5) return p.vel.y < 0 ? 'CHECK SINK' : 'EASE DOWN';
  return gain ? 'HOLD STEADY' : 'LOW GAIN · RETRY';
}

function discCue(z: number, net: number) {
  if (z > -177) return 'RELEASE · GLIDE';
  if (z > -215) return 'PULL 0.42s';
  if (z > -247) return 'RELEASE · RIDE';
  if (z > -281) return 'PUSH 0.53s';
  if (z > -341) return 'PULL 0.82s';
  return 'RELEASE ' + signedWork(net);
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
  private banked = false;
  private turned = false;
  private settled = 0;
  private exiting = false;
  exercise: 'wave' | 'crosswind' | 'ridge' | 'column' = 'wave';
  readonly chain = new LiftChain();
  readonly column = new SunColumn();
  get crosswind() { return this.exercise === 'crosswind'; }
  wind = 0;
  horizontalWind = 0;
  drag = 0;
  gravity = 0;
  kineticDelta = 0;

  /** A discarded frame gap cannot count toward a continuous glide. */
  interrupt() {
    this.#pilot = undefined;
    this.chain.reset();
    this.column.reset();
  }

  observe(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, signals: SimSignals) {
    const layer = sim.flowField.shearLayers[0];
    const b = p.aero.energyBudget;
    const column = this.exercise === 'column' && c.mode === 'practice';
    const world = column ? 'grand_harmonic' : 'calibration';
    if (!layer || p.flight?.world !== world || c.joined || c.start !== world) {
      this.interrupt();
      c.energyCue = '';
      return;
    }
    if (c.soaring) {
      if (this.#pilot !== p || sim.tickCount - this.tick > 240 || p.controls.boostRequested ||
          p.controls.throttle > 0 || b?.poweredImpulse) c.energyCue = '';
      return;
    }
    const unsafe = p.decohered || p.aero.glocActive || p.aero.glocRecovering ||
      (p.aero.blackoutFactor ?? 0) > 0.05 || p.flight.medium !== 'air' ||
      signals.recentTerrainScrape || signals.recentWaterSplash || p.aero.terrainProximityWarn;
    const missed = !column && this.exercise !== 'ridge' && (p.pos.z < (this.crosswind ? -750 : -520) ||
      this.crosswind && !this.banked && p.pos.z < -350 ||
      !this.crossed && p.pos.z < -310 || !this.pulled && p.pos.z < -270);
    if (!b || b.poweredImpulse > 1e-9 || b.thrust !== 0 || b.moonAssist !== 0 ||
        b.oberthAssist !== 0 || b.constraints !== 0 || p.controls.throttle !== 0 || unsafe) {
      this.interrupt();
      c.netWork = 0;
      c.energyCue = unsafe ? 'RECOVER' : missed ? 'RETRY · MISSIONS' :
        p.controls.throttleLever ? '0 · CUT POWER' :
        column && p.tier === 'velvet_saucer' && p.pos.z < 5 && p.pos.z > -93 ? 'PULL 1.5s' :
        this.exercise === 'wave' && p.tier === 'velvet_saucer' && p.pos.z < -58 ?
          (p.pos.z > -142 ? 'PULL 1.28s' : 'RELEASE · GLIDE') : 'SPOOL DOWN';
      return;
    }
    if (column) {
      if (this.#pilot !== p || sim.tickCount !== this.tick + 1) this.column.reset();
      this.#pilot = p;
      this.tick = sim.tickCount;
      c.energyCue = this.column.observe(p, sim.flowField.thermals.find(t => t.id === 'th_5'), activeControl(p));
      c.netWork = this.column.total;
      return;
    }
    if (this.exercise === 'ridge') {
      if (this.#pilot !== p || sim.tickCount !== this.tick + 1) this.chain.reset();
      this.#pilot = p;
      this.tick = sim.tickCount;
      c.energyCue = this.chain.observe(p, sim.flowField.thermals);
      c.netWork = this.chain.total;
      return;
    }
    const { forward, right, up } = bodyAxes(p.quat);
    const horizontal = kinetic(p.vel) - p.vel.y ** 2 / 2;
    if (this.#pilot !== p || sim.tickCount !== this.tick + 1) {
      this.#pilot = undefined;
      c.netWork = 0;
      if (p.pos.y > layer.altitude - 4 || Math.abs(p.vel.y) > 6 || horizontal < 800) {
        c.energyCue = missed ? 'RETRY · MISSIONS' : 'LEVEL BELOW ' + (layer.altitude - 4) + ' M';
        return;
      }
      this.#pilot = p;
      this.altitude = p.pos.y;
      this.heading = bearing(forward);
      this.track = bearing(p.vel);
      this.horizontal = horizontal;
      this.crossed = this.pushed = this.pulled = this.banked = this.turned = this.exiting = false;
      this.settled = this.wind = this.horizontalWind = this.drag = this.gravity = this.kineticDelta = 0;
      this.tick = sim.tickCount;
      c.energyCue = missed ? 'RETRY · MISSIONS' : this.crosswind ? 'READY · PULL' :
        p.tier === 'velvet_saucer' ? discCue(p.pos.z, 0) : 'GLIDE TO SHEAR';
      return;
    }

    this.tick = sim.tickCount;
    this.wind += b.wind;
    this.horizontalWind += b.horizontalWind;
    this.drag += b.aerodynamics;
    this.gravity += b.gravity;
    this.kineticDelta += b.kineticDelta;
    c.netWork = this.wind + this.drag;
    const near = p.flowSample.shearProximity > 0.1 && p.flowSample.shearDeltaU > 5;
    if (near && p.pos.y > layer.altitude + 4) this.crossed = true;
    if (!this.crossed && p.controls.pitch > 0.25) this.pulled = true;
    if (this.crossed && p.controls.pitch < -0.25) this.pushed = true;
    if (Math.abs(p.controls.roll) > 0.25 && Math.abs(right.y) > 0.5) this.banked = true;
    if (this.crossed && Math.cos(bearing(p.vel) - this.track) < Math.cos(Math.PI / 15)) this.turned = true;
    const heightError = p.pos.y - this.altitude;
    const maneuver = this.crosswind ? this.banked && this.turned && this.horizontalWind + this.drag > 45 : this.pushed;
    const track = angleError(p.vel, this.track);
    const heading = angleError(forward, this.heading);
    const bank = Math.atan2(-right.y, up.y) * 180 / Math.PI;
    const control = activeControl(p);
    const gain = this.drag < 0 && c.netWork > 45 && this.kineticDelta > 30 && horizontal > this.horizontal + 30;
    const earning = this.pulled && this.crossed && maneuver && near && p.pos.y < layer.altitude - 3 &&
      Math.abs(heightError) < 2.5 && Math.abs(p.vel.y) < 5 && Math.abs(right.y) < 0.25 && up.y > 0.9 &&
      Math.abs(track) < 4 && Math.abs(heading) < 4 &&
      !p.aero.isStalled && vLen(p.omega) < 0.6 && !control && gain;
    // Once the pilot checks the descent, stay in recovery even if the nose
    // bobs back above the entry height. Do not repeat the roll-in calls.
    if (this.crossed && p.pos.y < layer.altitude - 3 && p.vel.y > -7 && Math.abs(bank) < 25) {
      this.exiting = true;
    }
    this.settled = earning ? this.settled + 1 : 0;
    const fast = p.tier === 'stardust';
    if (this.settled >= 24) {
      c.soaring = true;
      c.energyCue = (this.crosswind ? 'SHEAR +' : 'WAVE +') + Math.round(c.netWork) + ' J/kg';
    } else if (missed || heightError < -12) {
      c.energyCue = 'RETRY · MISSIONS';
    } else if (this.exiting) {
      const advice = exitCue(p, gain && maneuver, heading, track, bank, heightError, control);
      c.energyCue = advice + ' ' + signedWork(c.netWork);
    } else if (this.crosswind) {
      c.energyCue = rollCue(p, c.netWork, this.crossed, this.altitude);
    } else if (p.tier === 'velvet_saucer') {
      c.energyCue = p.pos.z < -397 ? 'RETRY · MISSIONS' : discCue(p.pos.z, c.netWork);
    } else if (!this.pulled || !fast && p.pos.z > -212) {
      c.energyCue = p.pos.z > -182 ? 'GLIDE TO SHEAR' : fast ? 'TAP PULL 0.1s' : 'PULL 0.3s';
    } else if (!this.crossed || p.pos.z > (fast ? -285 : -304)) {
      c.energyCue = 'RELEASE · RIDE ' + signedWork(c.netWork);
    } else if (!this.pushed) {
      c.energyCue = p.pos.z < -380 ? 'RETRY · MISSIONS' : fast ? 'PUSH 0.17s' : 'PUSH 0.35s';
    } else {
      c.energyCue = 'LEVEL ' + Math.round(this.altitude) + 'M ' + signedWork(c.netWork);
    }
  }
}
