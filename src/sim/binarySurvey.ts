import type { FluidSimEngine } from './engine';
import { GravityField } from './gravity';
import { vec3, type Vec3 } from './math';

/** The general gravity probe also ranks single-moon pockets. The expedition
 * specifically asks for the low passage between Castor and Pollux. Find the
 * lower edge of that overlap and fly inside it, avoiding jumps between roots. */
function locate(field: GravityField, terrain: FluidSimEngine['terrain'], out: Vec3): boolean {
  const [a, b] = field.bodies;
  if (!a || !b) return false;
  const x = (a.pos.x + b.pos.x) / 2;
  const z = (a.pos.z + b.pos.z) / 2;
  const bottom = Math.max(105, terrain.heightAt(x, z) + 56);
  const top = (a.pos.y + b.pos.y) / 2 - 40;
  const point = vec3(x, bottom, z);
  function inside(y: number): boolean {
    point.y = y;
    const g = field.sample(point);
    return (g.tidalSaddleFactor ?? 0) > 0.25 && (g.binaryTidalStrength ?? 0) > 0 &&
      g.dominantBodyDist > 26;
  }
  for (let y = bottom; y <= top; y += 10) {
    if (!inside(y)) continue;
    let low = Math.max(bottom, y - 10);
    let high = y;
    for (let i = 0; i < 4; i++) {
      const mid = (low + high) / 2;
      if (inside(mid)) high = mid;
      else low = mid;
    }
    out.x = x;
    out.z = z;
    out.y = high;
    // Leave room below the pilot. As the pocket closes, stay between the
    // edges instead of following an invalid altitude into the moon.
    let ceiling = Math.min(top, high + 110);
    if (!inside(ceiling)) {
      low = high;
      for (let i = 0; i < 5; i++) {
        const mid = (low + ceiling) / 2;
        if (inside(mid)) low = mid;
        else ceiling = mid;
      }
      ceiling = low;
    }
    const center = (high + ceiling) / 2;
    if (inside(center)) out.y = center;
    return true;
  }
  return false;
}

/** Predict on a private copy of the orbit clock. A preview is never eligible
 * for a discovery, even when the player flies through its exact position. */
export class BinarySurvey {
  private readonly prediction: GravityField;
  private nextScan = 0;
  opensAt?: number;

  constructor(sim: FluidSimEngine) {
    this.prediction = new GravityField(sim.gravity.system);
  }

  move(sim: FluidSimEngine, target: Vec3): boolean {
    if (locate(sim.gravity, sim.terrain, target)) {
      this.opensAt = undefined;
      this.nextScan = 0;
      return true;
    }
    if (sim.simTime < this.nextScan) return false;
    this.opensAt = undefined;
    this.nextScan = sim.simTime + 2;
    for (let t = sim.simTime + 0.25; t <= sim.simTime + 24; t += 0.25) {
      this.prediction.step(t);
      if (!locate(this.prediction, sim.terrain, target)) continue;
      this.opensAt = this.nextScan = t;
      break;
    }
    return false;
  }
}
