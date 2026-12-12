import { bodyAxes, vec3 } from './math';
import type { AircraftState, CraftTierId, ShearLayerDef, ThermalColumnDef } from './types';

/** Prevailing easterly drift up the observatory ridge. The first thermal is
 * Aurelia's own. Getting to the second requires turning back into the wind. */
export function ridgeApproach(layer: ShearLayerDef, thermals: ThermalColumnDef[], tier: CraftTierId = 'sol_drifter') {
  // At Sol's entry speed the disc spends more energy on drag than
  // the southern slope returns. Join the same weather over the spur
  // between the first thermal and the high section of the ridge.
  const disc = tier === 'velvet_saucer';
  return {
    playerSpawnPos: disc ? vec3(265, 183, -30) : vec3(277, 183, 294),
    playerSpawnVel: vec3(0, 0, disc ? -42 : -57),
    shearLayers: [{ ...layer, upperWind: vec3(24, 0, 0), lowerWind: vec3(24, 0, 0) }],
    thermals: [...thermals, { id: 'observatory', x: 220, z: -460,
      radius: 60, peakUpdraft: 19, baseY: 80, topY: 615 }],
  };
}

/** Closest approach on the current ground track. The next core can
 * already be reachable even with a large bearing error on a close pass. */
function approach(p: AircraftState, target: ThermalColumnDef) {
  const dx = target.x - p.pos.x;
  const dz = target.z - p.pos.z;
  const speed = Math.max(1, Math.hypot(p.vel.x, p.vel.z));
  const along = (p.vel.x * dx + p.vel.z * dz) / speed;
  const across = (p.vel.x * dz - p.vel.z * dx) / speed;
  const gap = Math.abs(across) / target.radius;
  const distance = Math.hypot(dx, dz);
  const bearing = Math.round(Math.abs(Math.atan2(across, along)) * 180 / Math.PI);
  const side = across > 0 ? 'RIGHT' : 'LEFT';
  const label = gap < 0.55 ? Math.round(distance) + 'M' : side[0] + bearing + '°';
  return { gap, side, label, seconds: along / speed, passed: along < 0 && distance > target.radius };
}

/** On Sol the roll, pull and roll-out take most of four seconds at
 * ridge speed. Look through the first core to the one beyond it. */
function ridgeTurn(p: AircraftState, next: ReturnType<typeof approach>,
    far: ReturnType<typeof approach>, first: boolean): string {
  if (p.aero.isStalled) return 'UNLOAD · RECOVER';
  if (next.passed) {
    if (first) return 'RETRY · AIM FIRST CORE';
    return far.side === 'LEFT' ? 'RETRY · BANK L SOONER' : 'RETRY · LEVEL SOONER';
  }
  if (next.seconds > 3.7 && first) return '';
  const { right, up } = bodyAxes(p.quat);
  const bank = Math.atan2(-right.y, up.y) * 180 / Math.PI;
  const steep = Math.abs(bank) > 30;
  const level = bank > 0 ? 'LEFT' : 'RIGHT';
  if (Math.abs(bank) > 60) return 'EASE · ROLL ' + level;
  const aim = first && next.gap > 0.75 ? next : far;
  if (p.tier === 'stardust') {
    // Let the wing coast into a shallow bank. Use ground track to
    // decide when to unload, including the roll left after release.
    // A steep wing keeps turning well into the next pressure. Lead the
    // roll by about 1.3 metres of predicted miss per degree beyond 34°.
    // A shallow bank can stay in the turn longer before leveling out.
    const lead = Math.min(0.23, Math.max(-0.15, (Math.abs(bank) - 34) * 0.022));
    if (Math.abs(bank) > 23 && (aim.gap < 1 + lead || aim.side === level)) return 'ROLL ' + level + ' 0.22s';
    if (aim.gap < 0.75 || aim.seconds < 0) return '';
    if (Math.abs(bank) < 9) return 'BANK ' + aim.side + ' 0.22s';
    return 'EASE · LET TURN';
  }
  if (steep && (aim.gap < 1.15 || aim.side === level)) return 'ROLL ' + level + ' 0.50s';
  if (aim.gap < 0.75 || aim.seconds < 0) return '';
  if (!first && aim.seconds < 1.5) return 'MISS ' + aim.side + ' · RETRY';
  const correct = aim.side === 'LEFT' ? -bank : bank;
  if (correct < 10) return 'BANK ' + aim.side + (aim.gap > 1.45 ? ' 1.03s' : ' 0.60s');
  if (correct < 38 && aim.gap > 1.45) return 'HOLD + PULL 0.33s';
  return 'EASE · LET TURN';
}

// Velvet's rim takes time to load. Build lift before each change in
// terrain. The first thermal rolls the disc toward the observatory.
function discLine(p: AircraftState, plume: ThermalColumnDef, dome: ThermalColumnDef, score: string) {
  if (p.vel.y < -9 && p.controls.pitch < 0.2) return 'POWER · CHECK SINK';
  if (p.vel.z >= 0) return 'TURN NORTH';
  const first = p.pos.z - plume.z;
  const last = p.pos.z - dome.z;
  if (first > 185) return 'GLIDE TO PLUME';
  if (first > 112) return 'PULL 1.50s';
  if (first > -28) return 'RIDE PLUME ' + score;
  if (last > 93) return 'PULL 2.00s';
  if (last > 71) return 'RELEASE · RIDGE';
  if (last > 5) return 'PULL 2.17s';
  if (last < -dome.radius) return 'RETRY · CATCH PLUME';
  return 'COAST ' + score;
}

/** Compare the work in each distinct rising pocket with the cost of reaching
 * it. Award the chain only while the entire unpowered leg remains profitable. */
export class LiftChain {
  private source = '';
  private seconds = 0;
  private work = 0;
  private vertical = 0;
  private since = 0;
  private expired = false;
  readonly earned = new Set<string>();
  total = 0;

  reset() {
    this.source = '';
    this.seconds = this.work = this.vertical = this.since = this.total = 0;
    this.earned.clear();
    this.expired = false;
  }

  observe(p: AircraftState, thermals: ThermalColumnDef[]) {
    const b = p.aero.energyBudget!;
    const flow = p.flowSample;
    this.since += b.seconds;
    if (this.since > 14 + 1e-9) {
      this.reset();
      this.expired = true;
    }
    const net = b.wind + b.aerodynamics;
    this.total += net;
    const ridge = flow.ridgeLift ?? 0;
    let plume: ThermalColumnDef | undefined;
    let nearest = Infinity;
    for (const column of thermals) {
      const d = Math.hypot(column.x - p.pos.x, column.z - p.pos.z) / column.radius;
      if (d < 1.5 && d < nearest && p.pos.y > column.baseY && p.pos.y < column.topY) {
        plume = column;
        nearest = d;
      }
    }
    const source = plume && flow.thermalUpdraft > Math.max(3, ridge) ? plume.id : ridge > 3 ? 'ridge' : '';
    if (source !== this.source) {
      this.source = source;
      this.seconds = this.vertical = this.work = 0;
    }
    if (source && !this.earned.has(source)) {
      this.work += net;
      this.vertical += b.wind - b.horizontalWind;
      this.seconds += b.seconds;
      if (this.seconds >= 0.3 - 1e-9 && this.work > 20 && this.vertical > 20 && !p.aero.isStalled) {
        this.earned.add(source);
        this.since = 0;
      }
    }
    const value = Math.round(this.total);
    const score = (value > 0 ? '+' : '') + value;
    if (this.earned.size >= 3 && this.earned.has('ridge') && this.total > 0) return 'CHAIN ×' + this.earned.size + ' ' + score + ' J/kg';
    if (p.tier === 'velvet_saucer') {
      const plume = thermals.find(t => t.id === 'th_2');
      const dome = thermals.find(t => t.id === 'observatory');
      return plume && dome ? discLine(p, plume, dome, score) : 'NO PLUME · RETRY';
    }
    if (!this.earned.has('ridge')) return this.expired ? 'TIME · RETRY RIDGE' : 'RIDE RIDGE ' + score;
    const first = !this.earned.has('th_2');
    const second = thermals.find(t => t.id === 'observatory');
    const next = first ? thermals.find(t => t.id === 'th_2') : second;
    if (!next || !second) return 'NO PLUME · RETRY';
    const line = approach(p, next);
    const turn = ridgeTurn(p, line, first ? approach(p, second) : line, first);
    const cue = source && source !== 'ridge' ? 'PLUME' : 'RIDGE';
    return turn || cue + ' ×' + this.earned.size + ' ' + score + ' ' + line.label;
  }
}
