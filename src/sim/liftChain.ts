import { vec3 } from './math';
import type { AircraftState, ShearLayerDef, ThermalColumnDef } from './types';

/** Prevailing easterly drift up the observatory ridge. The first thermal is
 * Aurelia's own. Getting to the second requires turning back into the wind. */
export function ridgeApproach(layer: ShearLayerDef, thermals: ThermalColumnDef[]) {
  return {
    playerSpawnPos: vec3(277, 183, 294),
    playerSpawnVel: vec3(0, 0, -57),
    shearLayers: [{ ...layer, upperWind: vec3(24, 0, 0), lowerWind: vec3(24, 0, 0) }],
    thermals: [...thermals, { id: 'observatory', x: 220, z: -460,
      radius: 60, peakUpdraft: 19, baseY: 80, topY: 615 }],
  };
}

function bearing(p: AircraftState, target: ThermalColumnDef): string {
  const dx = target.x - p.pos.x;
  const dz = target.z - p.pos.z;
  const angle = Math.atan2(p.vel.x * dz - p.vel.z * dx, p.vel.x * dx + p.vel.z * dz);
  if (Math.abs(angle) < 0.07) return Math.round(Math.hypot(dx, dz)) + 'M';
  return (angle > 0 ? 'R' : 'L') + Math.round(Math.abs(angle) * 180 / Math.PI) + '°';
}

/** Compare the work in each distinct rising pocket with the cost of reaching
 * it. Award the chain only while the entire unpowered leg remains profitable. */
export class LiftChain {
  private source = '';
  private ticks = 0;
  private work = 0;
  private vertical = 0;
  private since = 0;
  readonly earned = new Set<string>();
  total = 0;

  reset() {
    this.source = '';
    this.ticks = this.work = this.vertical = this.since = this.total = 0;
    this.earned.clear();
  }

  observe(p: AircraftState, thermals: ThermalColumnDef[]) {
    const b = p.aero.energyBudget!;
    const flow = p.flowSample;
    if (++this.since > 120 * 14) this.reset();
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
      this.ticks = this.vertical = this.work = 0;
    }
    if (source && !this.earned.has(source)) {
      this.work += net;
      this.vertical += b.wind - b.horizontalWind;
      if (++this.ticks >= 36 && this.work > 20 && this.vertical > 20 && !p.aero.isStalled) {
        this.earned.add(source);
        this.since = 0;
      }
    }
    const value = Math.round(this.total);
    const score = (value > 0 ? '+' : '') + value;
    if (this.earned.size >= 3 && this.earned.has('ridge') && this.total > 0) return 'CHAIN ×' + this.earned.size + ' ' + score + ' J/kg';
    if (!this.earned.has('ridge')) return 'RIDE RIDGE ' + score;
    const next = thermals.find(t => t.id === (this.earned.has('th_2') ? 'observatory' : 'th_2'));
    const cue = source && source !== 'ridge' ? 'PLUME' : 'RIDGE';
    return cue + ' ×' + this.earned.size + ' ' + score + ' ' + (next ? bearing(p, next) : '');
  }
}
