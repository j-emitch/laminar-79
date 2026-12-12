import { advanceAscent, VENT, type VentAscent } from './depths';
import { FIXED_DT } from './engine';
import {
  flightOf, nextQualification, qualifyFlight, supportRating,
  type FlightState, type FlightWorld, type Qualification,
} from './flightMastery';
import { vDot, vLen } from './math';
import { carveCentered } from './propulsion';
import type { AircraftState, SimSignals } from './types';

export const LESSONS = {
  ridge: { world: 'calibration', title: 'Aurelia · Ridge', target: 9 },
  breach: { world: 'twin_mirrors', title: 'Pelagia · Breach', target: 12 },
  binary: { world: 'roche_slingshot', title: 'Orion · Binary', target: 15 },
} as const satisfies Record<Qualification, { world: FlightWorld; title: string; target: number }>;

/** Free flight stays quiet on earned lines. Y explicitly opts into another coached run. */
export function localLesson(f: FlightState, practice: boolean): Qualification | undefined {
  const next = nextQualification(f.chart);
  if (next && LESSONS[next].world === f.world) return next;
  if (practice) return f.chart.qualifications.find(line => LESSONS[line].world === f.world);
}

type Attempt =
  | { stage: 'approach' }
  | { stage: 'bank'; loaded: number; primed: boolean }
  | { stage: 'release'; ready: boolean }
  | { stage: 'climb'; altitude: number }
  | { stage: 'dive' }
  | { stage: 'channel'; x: number; z: number; deep: number }
  | { stage: 'vent' }
  | ({ stage: 'surface' } & VentAscent)
  | { stage: 'hop'; first: string; aimed: boolean }
  | { stage: 'clearRing' }
  | { stage: 'recover'; stable: number; vx: number; vz: number; entrySlope?: number; lower?: boolean };

const HOLD_SECONDS = 0.9;
const FIRST_EXIT_SECONDS = 0.75;

// The solo lesson teaches pulling before reaching the jet. Its established
// approach circle allows a wide line. Wave heave outside it is never a vent.
function ventApproach(p: AircraftState) {
  return Math.hypot(p.pos.x - VENT.x, p.pos.z - VENT.z) < 70;
}

function steeringCue(p: AircraftState, f: FlightState): string {
  f.cueAction = 'steer';
  return p.aero.boostOverheated ? 'STEER IN RING' : 'STEER OR HOLD N';
}

function lostControl(p: AircraftState, s: SimSignals, f: FlightState): boolean {
  // Depths emits both splash and burst on the first frame of an intentional entry.
  const entry = f.medium === 'entering' && s.recentWaterSplash && p.vel.y < 0;

  const hit = s.hitBurstPos;
  // A moon strike has a burst at the craft but no terrain-scrape flag.
  const impact = hit && Math.hypot(hit.x - p.pos.x, hit.y - p.pos.y, hit.z - p.pos.z) < 2;
  return Boolean((!entry && (impact || s.recentWaterSplash)) || s.recentTerrainScrape || p.decohered ||
    s.recentGlocEnter || s.recentGlocWakeUp || s.playerGlocActive || p.aero.glocActive ||
    p.aero.glocRecovering || (p.aero.blackoutFactor ?? 0) > 0.05 || (s.playerBlackout ?? 0) > 0.05);
}

function steady(p: AircraftState, bank: number): boolean {
  const { aero, vel, controls } = p;
  const speed = Math.hypot(vel.x, vel.z);
  return !aero.isStalled && !aero.terrainProximityWarn && (aero.agl ?? 0) > 8 &&
    speed > 25 && aero.airspeed > 30 && Math.abs(vel.y) < speed * 0.4 &&
    bank < 0.38 && vLen(p.omega) < 0.4 && Math.abs(aero.beta) < 0.3 &&
    aero.gLoad > -0.4 && aero.gLoad < 2.6 && !controls.boostRequested &&
    Math.max(Math.abs(controls.pitch), Math.abs(controls.roll), Math.abs(controls.yaw)) < 0.35;
}

/** One judge per active pilot. No pending state crosses a handoff, retry or missing tick. */
export class FlightJudge {
  private flight?: FlightState;
  private world?: FlightWorld;
  private attempt: Attempt = { stage: 'approach' };
  private time = -1;
  private since = 0;
  private steerTime = -Infinity;
  private steering = 0;
  private boosted = false;
  private message = '';
  private messageUntil = 0;
  private completed?: Qualification;
  private practicing = false;

  reset(f: FlightState, practicing = false): void {
    this.flight = f;
    this.world = f.world;
    this.time = -1;
    this.since = 0;
    this.steerTime = -Infinity;
    this.steering = 0;
    this.boosted = false;
    this.attempt = { stage: 'approach' };
    this.message = f.cue = '';
    f.cueAction = undefined;
    this.messageUntil = 0;
    this.completed = undefined;
    this.practicing = practicing;
  }

  private begin(attempt: Attempt): void {
    this.since = this.time;
    this.attempt = attempt;
    this.message = '';
    this.messageUntil = 0;
  }

  private retry(hint: string): void {
    this.begin({ stage: 'approach' });
    this.steerTime = -Infinity;
    this.steering = 0;
    this.message = hint + ' · Y RETRY';
    this.messageUntil = this.time + 4;
  }

  private recover(): void {
    this.begin({ stage: 'recover', stable: 0, vx: 0, vz: 0 });
  }

  step(p: AircraftState, s: SimSignals): void {
    const f = flightOf(p);
    if (this.flight !== f || this.world !== f.world) this.reset(f);
    if (s.simTime <= this.time) return;
    if (this.time < 0) this.since = s.simTime;
    else if (s.simTime - this.time > FIXED_DT * 1.5) this.reset(f);
    this.time = s.simTime;
    const line = localLesson(f, this.practicing);
    f.cue = '';
    f.cueAction = undefined;
    if (f.transit > 0) {
      if (this.attempt.stage !== 'approach' || this.practicing || this.message) this.reset(f);
      return;
    }
    if (!line) {
      if (this.attempt.stage !== 'approach') this.reset(f);
      if (this.completed) {
        const elapsed = this.time - this.messageUntil;
        const next = nextQualification(f.chart);
        if (elapsed < 0) f.cue = this.message;
        else if (elapsed < 3 && next) f.cue = 'NEXT · ' + LESSONS[next].title.toUpperCase();
        else if (elapsed < (next ? 6 : 3)) f.cue = 'Y · PRACTICE ' + this.completed.toUpperCase();
        else this.completed = undefined;
      }
      return;
    }

    // R gives route instructions above the atmosphere. Leave the arrival call
    // alone and start the local lesson clock when R can give a survey bearing.
    if (f.expedition && this.attempt.stage === 'approach' && p.pos.y >= 760) {
      this.since = this.time;
      return;
    }

    const { controls, quat: q, aero } = p;
    const ignition = Boolean(controls.boostRequested && !this.boosted);
    this.boosted = Boolean(controls.boostRequested);
    // A rebound in the same shell is still part of the failed pass, even
    // when contact happened before the first slingshot could register.
    const inRing = line === 'binary' && (aero.oberthWindowFactor ?? 0) > 0;
    if (this.attempt.stage === 'clearRing') {
      if (inRing || this.time < this.messageUntil) {
        f.cue = this.message;
        return;
      }
      this.begin({ stage: 'approach' });
    }
    if (lostControl(p, s, f) || (line !== 'breach' && f.medium !== 'air') ||
        (f.medium !== 'air' && (f.bottomClearanceM ?? Infinity) <= 1)) {
      if (inRing) {
        this.retry('CLEAR RING');
        this.attempt = { stage: 'clearRing' };
        f.cue = this.message;
      } else if (this.attempt.stage !== 'approach') this.retry('RESET WINGS');
      this.steerTime = -Infinity;
      this.steering = 0;
      return;
    }

    const roll = Math.atan2(2 * (q.x * q.y + q.w * q.z), 1 - 2 * (q.x ** 2 + q.z ** 2));
    const bank = Math.abs(roll);
    if (this.attempt.stage === 'recover') {
      this.settle(p, s, f, line, bank);
    } else if (line === 'ridge') {
      this.ridge(p, s, bank, ignition);
    } else if (line === 'breach') {
      this.breach(p, f);
    } else {
      this.binary(p, s);
    }
    f.cue = this.time < this.messageUntil ? this.message : this.coach(line, f, s, p, roll);
  }

  private ridge(p: AircraftState, s: SimSignals, bank: number, ignition: boolean): void {
    const a = this.attempt;
    const age = this.time - this.since;
    const { controls, aero } = p;
    const carve = flightOf(p).carve;
    const released = carveCentered(controls.pitch, controls.roll);
    if (a.stage === 'approach') {
      // A stick still springing through neutral after a miss cannot start another turn.
      if (!released && !aero.isStalled && aero.airspeed >= 40 && !controls.boostRequested &&
          bank > 0.18 && Math.abs(controls.roll) > 0.28 && controls.pitch > 0.2) {
        this.begin({ stage: 'bank', loaded: 0, primed: false });
      }
    } else if (a.stage === 'bank') {
      if (a.primed && carve === 'ready' && !ignition) return this.retry('RELEASE BOTH SOONER');
      if (ignition || age > 3 || aero.isStalled) return this.retry('EASE OFF FIRST');
      if (bank >= 0.42 && aero.gLoad >= 2.6) a.loaded += FIXED_DT;
      else if (a.loaded < 0.075) a.loaded = 0;
      // The ridge requires sustained bank and load. Propulsion also checks
      // the pull, using the previous completed force sample.
      a.primed = a.loaded >= 0.075 && (carve === 'loaded' || carve === 'released');
      if (released) {
        if (!a.primed) return this.retry('HOLD THE BANK');
        this.begin({ stage: 'release', ready: carve === 'released' });
      }
    } else if (a.stage === 'release') {
      // Propulsion owns both the physical settling deadline and the subsequent
      // ignition window. A separate lesson timer can expire mid-offer.
      if (aero.boostOverheated) {
        a.ready = false;
        if (ignition || !released || aero.isStalled || carve === 'ready') {
          return this.retry('LET BOOST COOL');
        }
        return;
      }
      if (!released || aero.isStalled) return this.retry('BOOST ON RELEASE');
      if (!ignition) {
        if (a.ready && carve !== 'released') return this.retry('BOOST SOONER');
        if (carve !== 'loaded' && carve !== 'released') return this.retry('LOAD AGAIN');
        a.ready = carve === 'released';
      }
      if (ignition && a.ready && s.recentWhipCarve) this.begin({ stage: 'climb', altitude: p.pos.y });
      else if (ignition) this.retry(a.ready ? 'BOOST SOONER' : 'WAIT FOR UNLOAD');
    } else if (a.stage === 'climb') {
      if (age > 6 || aero.isStalled) return this.retry('CLIMB THROUGH SHEAR');
      // The engine emits exactly 1 on the crossing tick, then decays the pulse.
      if (s.playerSoarPulse === 1 && aero.energyRate > 2.5 && p.vel.y > 2 &&
          p.pos.y > a.altitude + 2) this.recover();
    }
  }

  private breach(p: AircraftState, f: FlightState): void {
    const a = this.attempt;
    const age = this.time - this.since;
    const { medium, depthM, bottomClearanceM } = f;
    if (a.stage === 'approach') {
      // Depths only enters water on a committed descent. Airborne pitch
      // corrections cannot start the underwater timer or consume an attempt.
      if (medium === 'entering' && p.controls.pitch < -0.15 && p.vel.y < -1) {
        this.begin({ stage: 'dive' });
      }
    } else if (a.stage === 'dive') {
      if (age > 8 || medium === 'air' || medium === 'breaching') return this.retry('DIVE BELOW SWELL');
      if (medium === 'submerged' && depthM >= 4 && (bottomClearanceM ?? 0) > 2) {
        this.begin({ stage: 'channel', x: p.pos.x, z: p.pos.z, deep: 0 });
      }
    } else if (a.stage === 'channel') {
      if (age > 18 || medium === 'air' || medium === 'entering') return this.retry('FOLLOW THE CURRENT');
      if (medium !== 'submerged' || !(depthM >= 4 && (bottomClearanceM ?? 0) > 2)) {
        return this.retry('HOLD DEPTH FOR 45 M');
      }
      a.deep += FIXED_DT;
      if (a.deep >= 0.75 && Math.hypot(p.pos.x - a.x, p.pos.z - a.z) >= 45) {
        this.begin({ stage: 'vent' });
      }
    } else if (a.stage === 'vent') {
      if (age > 15 || medium !== 'submerged') return this.retry('PULL UP AT VENT');
      if (ventApproach(p) && p.controls.pitch > 0.12 && p.vel.y > 1) {
        // Legacy telemetry has only the approach circle. Live flights
        // must intercept the actual jet on this climb before surfacing.
        const ascent = { stage: 'surface' as const, plumeTicks: 0, rising: f.ventMps === undefined, breached: false };
        advanceAscent(ascent, p, Math.hypot(p.pos.x - VENT.x, p.pos.z - VENT.z));
        this.begin(ascent);
      }
    } else if (a.stage === 'surface') {
      if (age > 4 || medium === 'entering') return this.retry('RISE WITH VENT');
      if (!advanceAscent(a, p, Math.hypot(p.pos.x - VENT.x, p.pos.z - VENT.z))) {
        if (medium === 'submerged') return this.begin({ stage: 'vent' });
        return this.retry('RISE WITH VENT');
      }
      if (medium === 'breaching' && !a.breached) return this.retry('FOLLOW THE CURRENT');
      if (medium === 'air') {
        if (a.breached && depthM === 0 && p.vel.y > 1) this.recover();
        else this.retry('RISE WITH VENT');
      }
    }
  }

  private binary(p: AircraftState, s: SimSignals): void {
    const a = this.attempt;
    const { aero, controls } = p;
    const steering = Math.max(Math.abs(controls.roll), Math.abs(controls.pitch), Math.abs(controls.yaw)) > 0.25;
    const burn = controls.boostRequested && aero.boostActive;
    this.steering = !aero.isStalled && (aero.oberthWindowFactor ?? 0) > 0 && (steering || burn)
      ? this.steering + FIXED_DT : 0;
    if (this.steering >= 0.08) {
      this.steerTime = this.time;
      if (a.stage === 'hop' && this.time - this.since < FIRST_EXIT_SECONDS) a.aimed = true;
    }
    if (a.stage === 'hop' && this.time - this.since > 18) return this.retry('LINK BOTH MOONS');
    if (!s.recentSlingshot || aero.isStalled) return;
    const moon = aero.dominantBodyName;
    if (moon !== 'Castor-79' && moon !== 'Pollux-79') return;
    const aimed = this.time - this.steerTime < 1.5;
    if (a.stage === 'hop' && a.first !== moon && (s.playerSlingshotChain ?? 0) >= 2) {
      if (a.aimed || aimed) this.recover();
      else this.retry('STEER INTO PASS');
    } else {
      this.begin({ stage: 'hop', first: moon, aimed });
    }
  }

  private settle(p: AircraftState, s: SimSignals, f: FlightState, line: Qualification, bank: number): void {
    const a = this.attempt;
    if (a.stage !== 'recover') return;
    if (this.time - this.since > 8 || f.medium !== 'air') return this.retry('ROLL LEVEL');
    const { vel, aero } = p;
    const toward = aero.dominantBodyDir;
    const leaving = line !== 'binary' || (toward && vDot(vel, toward) < 0);
    if (!leaving || !steady(p, bank) || s.recentWhipCarve || s.recentSlingshot || s.playerSoarPulse === 1) {
      a.stable = 0;
      return;
    }
    const speed = Math.hypot(vel.x, vel.z);
    if ((a.vx * vel.x + a.vz * vel.z) / speed < 0.98) {
      a.stable = 0;
      a.vx = vel.x / speed;
      a.vz = vel.z / speed;
    }
    a.stable += FIXED_DT;
    if (a.stable + 1e-9 < HOLD_SECONDS) return;
    const replay = this.practicing && f.chart.qualifications.includes(line);
    if (!replay && !qualifyFlight(f.chart, line)) return;
    this.begin({ stage: 'approach' });
    this.practicing = false;
    this.completed = line;
    this.message = replay ? 'PRACTICE · CLEAN ' + line.toUpperCase()
      : f.chart.qualifications.length + '/3 · ' + supportRating(f.chart) + ' G CRADLE EARNED';
    this.messageUntil = this.time + 3;
  }

  private coach(line: Qualification, f: FlightState, s: SimSignals, p: AircraftState, roll: number): string {
    const a = this.attempt;
    switch (a.stage) {
      case 'approach': {
        const label = f.chart.qualifications.includes(line) ? 'PRACTICE' : LESSONS[line].target + ' G';
        if (line === 'breach') {
          if (f.medium !== 'air') return '';
          const nearSurface = p.aero.overWater && (p.aero.waterDepth ?? 0) >= 12 &&
            (p.aero.agl ?? Infinity) <= 12 && p.vel.y >= -12;
          if (nearSurface && p.aero.diveHeld && p.vel.y < 0) return 'HOLD TO WATER';
          if (nearSurface && Math.abs(p.pos.x) < 70 && p.pos.z > 180 && p.pos.z < 520 && p.vel.z < 0) {
            f.cueAction = 'dive';
            return label + ' · SHIFT + DIVE';
          }
          if (this.time - this.since > 12) return '';
          return label + (f.expedition && this.time - this.since < 6 ? ' · R FOR CHANNEL' : ' · Y FOR APPROACH');
        }
        if (line === 'binary') {
          if ((p.aero.oberthWindowFactor ?? 0) > 0) return steeringCue(p, f);
          return this.time - this.since > 12 ? '' : label + ' · SKIM GOLD RING';
        }
        if (this.time - this.since > 12 || (!this.practicing && !f.expedition && s.tutorialStep < 2)) return '';
        return label + (p.tier === 'sol_drifter' ? ' · BANK A/D + PULL' : ' · BANK D + PULL');
      }
      case 'bank': return a.primed ? 'EASE OFF' : 'HOLD THE BANK';
      case 'release':
        if (p.aero.boostOverheated) return 'BOOST COOLING';
        return a.ready ? 'TAP N · BOOST' : 'WAIT FOR UNLOAD';
      case 'climb':
        // Near knife-edge or inverted, pulling won't carry the pilot up through the layer.
        if (Math.abs(roll) > 1.35) {
          f.cueAction = 'counterRoll';
          return (roll < 0 ? 'A' : 'D') + ' · ROLL LEVEL';
        }
        return 'CLIMB THROUGH SHEAR';
      case 'dive': return 'RELEASE · RIDE CURRENT';
      case 'channel': return 'FOLLOW THE CURRENT';
      case 'surface':
      case 'vent': {
        // The pilot may start pulling anywhere in the approach circle.
        // Keep coaching the intercept until this ascent touches the jet.
        if (a.stage === 'surface' && (a.rising || (f.ventMps ?? 0) > 0)) return 'RISE THROUGH SWELL';
        if (!ventApproach(p)) return 'FOLLOW THE CURRENT';
        // A parallel pass can enter the lesson circle without ever
        // intercepting the plume. Call the correction before the pull.
        const dx = VENT.x - p.pos.x, dz = VENT.z - p.pos.z;
        const speed = Math.hypot(p.vel.x, p.vel.z);
        const cross = dz * p.vel.x - dx * p.vel.z;
        if (f.ventMps !== undefined && f.ventMps <= 1) {
          if (p.vel.x * dx + p.vel.z * dz <= 0) return 'TURN BACK TO VENT';
          if (Math.abs(cross) > 37 * speed) return cross > 0 ? 'VENT RIGHT' : 'VENT LEFT';
        }
        return 'PULL UP AT VENT';
      }
      case 'clearRing': return this.message;
      case 'hop':
        // A glancing pass can count on the very first tick in the shell.
        // Keep teaching the burn while steering can still direct that exit.
        if (!a.aimed && (p.aero.oberthWindowFactor ?? 0) > 0 &&
            (this.time - this.since < FIRST_EXIT_SECONDS || p.aero.dominantBodyName !== a.first)) {
          return steeringCue(p, f);
        }
        return a.first === 'Castor-79' ? 'SKIM POLLUX' : 'SKIM CASTOR';
      case 'recover': {
        if (a.stable > 0) return 'HOLD HEADING';
        const slope = p.vel.y / Math.max(1, Math.hypot(p.vel.x, p.vel.z));
        // Let a decaying plume settle naturally if the measured trend puts
        // it inside the stable envelope within one heading hold. Once given,
        // keep the correction until level. This never advances the hold.
        if (line === 'breach') {
          a.entrySlope ??= slope;
          const age = this.time - this.since;
          const sustained = age > 0 && slope + (slope - a.entrySlope) * HOLD_SECONDS / age >= 0.4;
          a.lower = slope >= 0.4 && (a.lower === true || slope >= 0.8 || sustained);
          if (a.lower) return 'LOWER NOSE GENTLY';
        } else if (slope >= 0.4) return 'LOWER NOSE GENTLY';
        if (slope <= -0.4) return 'RAISE NOSE GENTLY';
        return 'LEVEL WINGS · EASE OFF';
      }
    }
  }
}
