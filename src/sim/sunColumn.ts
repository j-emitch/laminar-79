import { bodyAxes, vLen, vec3 } from './math';
import type { AircraftState, ThermalColumnDef } from './types';

/** The natural Sahara plume. Only the launch line changes. */
export const sunApproach = () => ({
  playerSpawnPos: vec3(-25, 325, 85),
  playerSpawnVel: vec3(0, 0, -65),
});

/** Distance north to the heat source. Split the pull during spool-down
 * so the rim can shed angle of attack before the core lifts the disc. */
export function discColumnCue(dz: number) {
  if (dz > 216) return 'SPOOL DOWN';
  if (dz > 185) return 'PULL 0.48s';
  if (dz > 157) return 'RELEASE · GLIDE';
  if (dz > 90) return 'PULL 1.21s';
  return 'RELEASE · RIDE';
}

/** Trade a climb in 1.28 g for a level, fast exit. Require actual vertical
 * work while inside this plume and charge drag along the entire glide. */
export class SunColumn {
  private altitude = 0;
  private speed = 0;
  private coreSeconds = 0;
  private active = false;
  private levelSeconds = 0;
  vertical = 0;
  total = 0;
  earned = false;

  reset() {
    this.altitude = this.speed = this.coreSeconds = this.levelSeconds = this.vertical = this.total = 0;
    this.active = this.earned = false;
  }

  observe(p: AircraftState, source: ThermalColumnDef | undefined, control: string) {
    if (!source) return 'NO COLUMN · RETRY';
    const b = p.aero.energyBudget!;
    if (this.earned) {
      this.levelSeconds += b.seconds;
      return this.levelSeconds <= 2.2 + 1e-9 ? this.result() : '';
    }
    const speed = Math.hypot(p.vel.x, p.vel.z);
    if (this.speed === 0) {
      this.speed = speed;
      this.altitude = p.pos.y;
    }
    const radius = Math.hypot(p.pos.x - source.x, p.pos.z - source.z) / source.radius;
    const updraft = p.flowSample.thermalUpdraft;
    if (radius < 1 && updraft > 0) this.vertical += b.wind - b.horizontalWind;
    if (radius < 0.5 && updraft > 18) this.coreSeconds += b.seconds;
    this.total += b.wind + b.aerodynamics;
    if (Math.abs(p.controls.pitch) > 0.25) this.active = true;

    const height = p.pos.y - this.altitude;
    const retained = Math.round(100 * speed / this.speed);
    const centered = Math.abs(p.vel.y) < 4 && bodyAxes(p.quat).up.y > 0.94 &&
      !control && !p.aero.isStalled && vLen(p.omega) < 0.6;
    const profitable = this.coreSeconds >= 0.3 - 1e-9 && this.active && height >= 55 &&
      speed >= this.speed * 0.75 && this.vertical > 230 && this.total > 100;
    const downstream = p.pos.z < source.z;
    const clear = downstream && radius > 1 && updraft < 9;
    this.levelSeconds = clear && profitable && centered ? this.levelSeconds + b.seconds : 0;
    if (this.levelSeconds >= 0.2 - 1e-9) {
      this.earned = true;
      return this.result();
    }

    const dz = p.pos.z - source.z;
    if (dz < -210 || clear && !profitable) return 'MISSED · RETRY';
    const disc = p.tier === 'velvet_saucer';
    const fast = p.tier === 'stardust';
    if (disc && dz > 90) return discColumnCue(dz);
    if (fast && dz > 72) return dz > 95 ? 'RIDE TO CORE' : 'PULL 0.15s';
    if (dz > (fast ? -3 : -7)) return 'RIDE +' + Math.round(height) + 'M';
    if (!disc && dz > (fast ? -26 : -45)) return fast ? 'PUSH 0.17s' : 'PUSH 0.67s';
    if (control) return 'RELEASE ' + control;
    if (clear && !centered) return (p.vel.y > 4 ? 'EASE DOWN' : p.vel.y < -4 ? 'CHECK SINK' : 'LEVEL WINGS') + ' ' + retained + '%';
    return 'COAST ' + retained + '% +' + Math.round(height) + 'M';
  }

  private result() {
    return 'COLUMN +' + Math.round(this.total) + ' J/kg';
  }
}
