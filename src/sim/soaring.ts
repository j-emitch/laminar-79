import type { ChorusFlight } from './chorus';
import type { FluidSimEngine } from './engine';
import { crosswindTarget, fineStroke, workSplit } from './crosswindPanel';
import { RollGuide, lateralJump } from './rollGuide';
import { discColumnCue, SunColumn } from './sunColumn';
import { LiftChain } from './liftChain';
import { kinetic } from './flightEnergy';
import { recommendedStop } from './detents';
import { bodyAxes, vLen, vec3, type Vec3 } from './math';
import type { AircraftState, CraftTierId, ShearLayerDef, SimSignals } from './types';

/** The exercise shares its weather with every airfoil, plume and particle.
 * No change to the original Aurelia sortie or solo expedition. */
export function soarApproach(layer: ShearLayerDef, tier: CraftTierId = 'sol_drifter') {
  // The low-aspect disc follows the thinner inversion above the tarn.
  // A broad crest lets the unpowered rim ride the return flow attached.
  if (tier === 'velvet_saucer') return {
    playerSpawnPos: vec3(0, 246, 15),
    playerSpawnVel: vec3(0, 0, -65),
    shearLayers: [{
      ...layer, upperWind: vec3(3, 0, -54), lowerWind: vec3(0, 0, -5),
      billows: { crestZ: -202, wavelength: 190, peak: 21, depth: 10, span: 120 },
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

/** Limit training cams to the current solo exercise. During a rescue,
 * both the outward journey and the final salute use the original yoke. */
export function glideStops(world: string | undefined, c: ChorusFlight | undefined, tier?: CraftTierId) {
  if (world !== 'calibration' || c?.mode !== 'practice' || c.start !== world || c.joined) return;
  if (c.glide.crosswind || c.glide.exercise === 'wave' && tier === 'stardust') return tier;
}

// The main push is always hand-flown. At the trough the light inner
// grooves can replace a full-travel 30–40 ms tap. Between the lightest
// full stroke and the strongest light stroke, time a longer O press.
function waveTarget(cue: string) {
  if (cue === 'TAP PULL 0.09s') return '[4] ' + cue;
  const catchCue = cue.match(/^CATCH (PULL|PUSH) 0\.(\d\d)s$/);
  if (!catchCue) return '';
  const duration = Number(catchCue[2]);
  const action = 'CATCH ' + catchCue[1];
  if (duration <= 4) return 'O + [' + (duration === 4 ? 6 : 5) + '] ' + action;
  if (duration < 7 && catchCue[1] === 'PUSH') {
    return 'O + ' + action + (duration === 5 ? ' 0.17s' : ' 0.20s');
  }
  if (duration <= 7 && catchCue[1] === 'PULL') return 'O + [6] ' + action;
  return duration <= 14 ? '[' + recommendedStop('stardust', 'pitch', duration) + '] ' + action : '';
}

export type GlacierJet = 'east' | 'west' | 'light';

/** A glacial jet over still air. A westerly crossing reverses the roll.
 * A six percent lighter jet gives less energy to spend on recovery. */
export function crosswindApproach(layer: ShearLayerDef, tier: CraftTierId, jet: GlacierJet = 'east') {
  const scale = jet === 'west' ? -1 : jet === 'light' ? 0.94 : 1;
  return {
    playerSpawnPos: vec3(0, 238, 15),
    playerSpawnVel: vec3(0, 0, -73),
    shearLayers: [{
      ...layer, centerZ: -350, thickness: 3.5, billows: undefined,
      upperWind: tier === 'stardust' ? vec3(42 * scale, 0, -10) : vec3(58 * scale, 0, -12),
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

function exitCue(p: AircraftState, gain: boolean, heading: number, track: number,
    bank: number, height: number, control: string, harvesting: boolean) {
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
  // An aligned return can still be earning the last few joules as the
  // next crest catches the wing. Do not abandon an improving glide.
  return gain ? 'HOLD STEADY' : harvesting ? 'RIDE CREST' : 'LOW GAIN · RETRY';
}

// The disc has to settle its rim before it reaches the first updraft.
// Phase is in wavelengths from the crest, increasing northbound.
function discCue(phase: number, net: number) {
  if (phase < -0.126) return 'RELEASE · GLIDE';
  if (phase < 0.07) return 'PULL 0.42s';
  if (phase < 0.23) return 'RELEASE · RIDE';
  if (phase < 0.415) return 'PUSH 0.53s';
  if (phase < 0.69) return 'PULL 0.82s';
  return 'RELEASE ' + signedWork(net);
}

/** Signed translational energy in J/kg accumulated only while actually unpowered.
 * Power, impacts, orbital assists or a different airframe end the run. */
export class SoaringLine {
  #pilot?: AircraftState;
  private tick = -1;
  private peak = 0;
  jet: GlacierJet = 'east';
  target = '';
  receipt = '';
  fine = '';
  preferFine = false;

  /** Keep the pilot's selected pressure and timing on one instrument line. */
  primary(cue: string) {
    return this.preferFine && this.fine ? this.fine : cue;
  }

  private altitude = 0;
  private heading = 0;
  private track = 0;
  private horizontal = 0;
  private crossed = false;
  private pulled = false;
  private pushed = false;
  private wavePush = '';
  private catchCall = '';
  private checkedAt = -1;
  private banked = false;
  private turned = false;
  private settled = 0;
  private earnedAt = 0;
  private exiting = false;
  private readonly rollGuide = new RollGuide();
  exercise: 'wave' | 'crosswind' | 'ridge' | 'column' = 'wave';
  readonly chain = new LiftChain();
  readonly column = new SunColumn();
  get crosswind() { return this.exercise === 'crosswind'; }
  get tracking() { return !!this.#pilot; }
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

  /** Near peak sink the fast wing still has roughly 1.85 s to run to its
   * low point. Allow 250 ms for the current load and about 20 m of lift
   * from the following crest. This is a cue, never an input. */
  private catchWave(p: AircraftState, phase: number, height: number, time: number) {
    if (this.checkedAt < 0 && phase >= 0.432) {
      this.checkedAt = time;
      if (phase > 0.45 || p.vel.y >= 0 || p.aero.isStalled) return '';
      const predicted = height + 1.85 * (p.vel.y + 2.45 * p.aero.gLoad) + 20;
      if (predicted < -3.2) {
        this.catchCall = 'CATCH PULL ' + Math.min(0.15, -0.0115 * predicted).toFixed(2) + 's';
      } else if (predicted > 2.05) {
        this.catchCall = 'CATCH PUSH ' + Math.max(0.03, Math.min(0.11, (predicted - 0.35) * 0.008)).toFixed(2) + 's';
      }
    }
    if (time - this.checkedAt > 0.45 || Math.abs(p.controls.pitch) > 0.08) this.catchCall = '';
    return this.catchCall;
  }

  observe(sim: FluidSimEngine, p: AircraftState, c: ChorusFlight, signals: SimSignals) {
    this.fine = '';
    if (!this.crosswind) this.target = '';
    if (this.crosswind && p.tier === 'stardust' && p.controls.shortThrow) this.preferFine = true;
    const layer = sim.flowField.shearLayers[0];
    const b = p.aero.energyBudget;
    const column = this.exercise === 'column' && c.mode === 'practice';
    const source = column ? sim.flowField.thermals.find(t => t.id === 'th_5') : undefined;
    const world = column ? 'grand_harmonic' : 'calibration';
    if (!layer || p.flight?.world !== world || c.joined || c.start !== world) {
      this.interrupt();
      this.target = this.receipt = c.energyCue = '';
      return;
    }
    if (c.soaring) {
      if (this.#pilot !== p || sim.simTime - this.earnedAt > 2 + 1e-9 || p.controls.boostRequested ||
          p.controls.throttle > 0 || b?.poweredImpulse) this.target = this.receipt = c.energyCue = '';
      return;
    }
    const unsafe = p.decohered || p.aero.glocActive || p.aero.glocRecovering ||
      (p.aero.blackoutFactor ?? 0) > 0.05 || p.flight.medium !== 'air' ||
      signals.recentTerrainScrape || signals.recentWaterSplash || p.aero.terrainProximityWarn;
    const wave = layer.billows;
    const phase = wave ? (wave.crestZ - p.pos.z) / wave.wavelength : 0;
    const disc = p.tier === 'velvet_saucer';
    // The rim keeps climbing after the crest turns to sink. Delay the
    // miss call while rising, but still require a real upper crossing.
    const coastingUp = disc && p.vel.y > 0 && phase < 0.415;
    const missed = this.crosswind
      ? Math.hypot(p.pos.x - layer.centerX, p.pos.z - layer.centerZ) > layer.radius ||
        !this.pulled && c.netWork < -150 || !this.crossed && c.netWork < -320 ||
        this.crossed && !this.banked && p.vel.y < 0
      : this.exercise === 'wave' && (!wave || !wave.peak || phase > (disc ? 1.4 : 1.2) ||
        !this.crossed && phase > 0.25 && !coastingUp || !this.pulled && phase > 0.045);
    if (!b || b.poweredImpulse > 1e-9 || b.thrust !== 0 || b.moonAssist !== 0 ||
        b.oberthAssist !== 0 || b.constraints !== 0 || p.controls.throttle !== 0 || unsafe) {
      if (this.crosswind) {
        const u = layer.upperWind.x - layer.lowerWind.x;
        const jet = 'JET ' + (u < 0 ? 'W' : 'E') + Math.round(Math.abs(u));
        this.target = this.receipt ? 'LAST · ' + (this.peak > 100 ? 'RECOVERY' : 'ENTRY') :
          jet + ' · [4–9]+STICK';
      }
      this.interrupt();
      c.netWork = 0;
      // Stripping the governor changes Sol's launch law. Advertise the
      // damper used to time the calls, leaving the pilot free to fly Direct.
      const direct = p.tier === 'sol_drifter' && p.controls.flightLaw === 'DIRECT';
      c.energyCue = unsafe ? 'RECOVER' : missed ? 'RETRY · MISSIONS' :
        direct ? (p.controls.throttleLever ? 'H + 0 · SAS AND CUT' : 'H · SAS FOR CALLS') :
        p.controls.throttleLever ? '0 · CUT POWER' :
        disc && source ? discColumnCue(p.pos.z - source.z) :
        this.exercise === 'wave' && disc && phase > -0.75 ?
          (phase < -0.31 ? 'PULL 1.28s' : 'RELEASE · GLIDE') : 'SPOOL DOWN';
      return;
    }
    if (column) {
      if (this.#pilot !== p || sim.tickCount !== this.tick + 1) this.column.reset();
      this.#pilot = p;
      this.tick = sim.tickCount;
      c.energyCue = this.column.observe(p, source, activeControl(p));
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
      this.rollGuide.reset();
      this.peak = 0;
      this.wavePush = '';
      this.catchCall = '';
      this.checkedAt = -1;
      this.target = this.receipt = '';
      this.altitude = p.pos.y;
      this.heading = bearing(forward);
      this.track = bearing(p.vel);
      this.horizontal = horizontal;
      this.crossed = this.pushed = this.pulled = this.banked = this.turned = this.exiting = false;
      this.settled = this.wind = this.horizontalWind = this.drag = this.gravity = this.kineticDelta = 0;
      this.tick = sim.tickCount;
      c.energyCue = missed ? 'RETRY · MISSIONS' : this.crosswind ? 'READY · PULL' :
        disc ? discCue(phase, 0) : 'GLIDE TO SHEAR';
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
    this.settled = earning ? this.settled + b.seconds : 0;
    const fast = p.tier === 'stardust';
    if (this.settled >= 0.2 - 1e-9) {
      this.earnedAt = sim.simTime;
      c.soaring = true;
      c.energyCue = (this.crosswind ? 'SHEAR +' : 'WAVE +') + Math.round(c.netWork) + ' J/kg';
    } else if (missed || heightError < -12) {
      c.energyCue = 'RETRY · MISSIONS';
    } else if (this.exiting) {
      const harvesting = !this.crosswind && maneuver && b.wind + b.aerodynamics > 0;
      const advice = exitCue(p, gain && maneuver, heading, track, bank, heightError, control, harvesting);
      const guide = this.crosswind ? this.rollGuide.recovery(p, track, sim.simTime, advice) : advice;
      const level = this.crosswind ? this.rollGuide.levelCorrection(p, track, bank, sim.simTime) : '';
      const nudge = this.crosswind && c.mode === 'practice' && !control && !earning
        ? this.rollGuide.heightCorrection(p, track, bank, heightError, c.netWork, sim.simTime) : '';
      c.energyCue = level || nudge || guide + ' ' + signedWork(c.netWork);
    } else if (this.crosswind) {
      c.energyCue = this.rollGuide.observe(p, layer, this.track, track, bank, heightError, this.crossed,
        this.pulled, signedWork(c.netWork), sim.simTime);
    } else if (!wave || p.vel.z >= 0) {
      c.energyCue = 'TURN NORTH';
    } else if (disc) {
      c.energyCue = discCue(phase, c.netWork);
    } else {
      // The updraft begins a quarter wave before the crest and ends a
      // quarter wave beyond it. Lead both crossings at current ground speed.
      const period = wave.wavelength / -p.vel.z;
      const toLift = (-0.25 - phase) * period;
      const toSink = (0.25 - phase) * period;
      if (!this.pulled || !fast && phase < -0.22) {
        c.energyCue = toLift > 0.40 ? 'GLIDE TO SHEAR' : fast ? 'TAP PULL 0.09s' : 'PULL 0.29s';
      } else if (!this.crossed || toSink > (fast ? 0.55 : 0.20)) {
        c.energyCue = 'RELEASE · RIDE ' + signedWork(c.netWork);
      } else if (!this.pushed) {
        // A faster climb needs more push to turn through the crest.
        // Size the stroke from vertical speed and latch one readable call.
        if (!this.wavePush) {
          const excess = Math.max(-4, Math.min(4, p.vel.y - 29.5));
          // An unusually shallow climb cannot afford the same push.
          // Spend less time nose-down before the lee-side sink arrives.
          const shortfall = Math.max(0, -excess - 2.3);
          const pressure = fast
            ? Math.max(0.11, 0.168 + 0.013 * excess + 0.0009 * excess ** 2 - 0.025 * shortfall)
            : Math.max(0.35, Math.min(0.38, 0.35 + 0.10 * (p.vel.y - 12.2)));
          this.wavePush = 'PUSH ' + pressure.toFixed(2) + 's';
        }
        c.energyCue = phase > 0.55 ? 'RETRY · MISSIONS' : this.wavePush;
      } else {
        const recovery = fast ? this.catchWave(p, phase, heightError, sim.simTime) : '';
        c.energyCue = recovery || 'LEVEL ' + Math.round(this.altitude) + 'M ' + signedWork(c.netWork);
      }
    }
    if (this.crosswind) {
      this.peak = Math.max(this.peak, c.netWork);
      const jump = lateralJump(layer, this.track);
      if (fast) this.fine = fineStroke(c.energyCue, this.rollGuide.flareSink, this.rollGuide.flareSpeed, jump);
      this.receipt = workSplit(this.horizontalWind, this.wind, this.drag);
      this.target = crosswindTarget(p.tier, c.energyCue, jump, bank,
        heightError, p.vel.y, track, layer.altitude + 4 - this.altitude, this.exiting,
        c.netWork, this.peak, this.rollGuide.flareLead,
        this.rollGuide.pullAtBank ? -Math.sign(jump) * p.omega.z * 180 / Math.PI : undefined,
        this.rollGuide.releaseAngle(fast)).slice(0, 22);
    } else if (glideStops(p.flight.world, c, p.tier) === 'stardust') {
      this.target = waveTarget(c.energyCue);
    }
  }
}
