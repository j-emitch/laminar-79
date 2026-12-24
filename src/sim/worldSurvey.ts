import { assertNever } from './craftSpecs';
import type { FluidSimEngine } from './engine';
import { discoverWorld, flightOf, type FlightWorld } from './flightMastery';
import { BinarySurvey } from './binarySurvey';
import type { Vec3 } from './math';
import type { AircraftState, ThermalColumnDef } from './types';

export const SURVEY_LINES: Record<FlightWorld, string> = {
  calibration: 'East cirque wave · climb the sunlit glacier plume through the upper shear floor',
  twin_mirrors: 'Blue channel vent · dive north through the turquoise pass and rise out of the mirror plume',
  roche_slingshot: 'Binary saddle · slip through the weightless violet pocket beneath Castor & Pollux',
  grand_harmonic: 'Playa dust spiral · intercept the drifting desert vortex column above the white salt pan',
  velvet_shear: 'Karst mist vault · skim beneath the Emerald Span through plunging tepui cataract outflow',
  vulcan_caldera: 'Obsidian vent plume · spiral straight out of the steaming central caldera island at 24 m/s',
  borealis_fjord: 'Aurora sky-arch · carve low north beneath the glowing glacial arch through polar air',
  free_flight: 'Continental divide · cross south from alpine wave lift through tepui jungle to coral ocean',
};

export const DUST_COLUMN = 'playa_spiral';

/** Predict the same column the flow solver and scenery will use. */
export function dustColumnAt(time: number): Vec3 {
  return { x: 340 + Math.sin(time * 0.14) * 78, y: 221, z: -240 + Math.cos(time * 0.14) * 52 };
}

interface Fix extends Vec3 { radius: number }
function fix(x: number, y: number, z: number, radius: number): Fix {
  return { x, y, z, radius };
}

/** Survey marks share their coordinates with the scenery and the radio.
 * This is navigation only. No rating, boost, license or currency is awarded. */
export class WorldSurvey {
  readonly marks: Fix[] = [];
  readonly binary?: BinarySurvey;
  private column?: ThermalColumnDef;
  private lastMark = -Infinity;
  index = 0;
  available = true;

  constructor(sim: FluidSimEngine, world: FlightWorld) {
    switch (world) {
      case 'calibration':
        this.marks.push(fix(320, 230, -530, 64));
        break;
      case 'twin_mirrors': {
        const surface = sim.terrain.waterHeightAt(0, 100);
        this.marks.push(fix(0, surface - 13, 310, 34), fix(0, surface - 12, 100, 38));
        sim.flowField.thermals.push({
          id: 'mirror_vent', x: 0, z: 100, baseY: surface - 25, topY: surface + 205, radius: 50, peakUpdraft: 16,
        });
        break;
      }
      case 'roche_slingshot':
        this.binary = new BinarySurvey(sim);
        this.marks.push(fix(0, 0, 0, 70));
        break;
      case 'grand_harmonic':
        this.marks.push(fix(340, 180, -240, 72));
        this.column = { id: DUST_COLUMN, x: 340, z: -240, baseY: 22, topY: 420, radius: 75, peakUpdraft: 20 };
        sim.flowField.thermals.push(this.column);
        break;
      case 'velvet_shear': {
        const bridge = sim.landmarks.find(l => l.kind === 'karst_bridge')!;
        this.marks.push(fix(bridge.pos.x, bridge.pos.y + 38, bridge.pos.z, 31));
        break;
      }
      case 'vulcan_caldera': {
        const vent = sim.landmarks.find(l => l.id === 'vulcan_caldera_vent');
        this.marks.push(fix(vent?.pos.x ?? 10, (vent?.pos.y ?? 34) + 145, vent?.pos.z ?? -460, 82));
        break;
      }
      case 'borealis_fjord': {
        const arch = sim.landmarks.find(l => l.id === 'borealis_ice_arch_1') ??
          sim.landmarks.find(l => l.kind === 'ice_arch');
        const ax = arch?.pos.x ?? sim.terrain.riverCenterX(-320);
        const ay = (arch?.pos.y ?? 20) + 48;
        const az = arch?.pos.z ?? -320;
        this.marks.push(fix(ax, ay, az, 46));
        break;
      }
      case 'free_flight':
        this.marks.push(fix(-240, 285, -670, 109), fix(-360, 254, -130, 110), fix(-180, 126, 420, 100));
        break;
      default:
        assertNever(world, 'FlightWorld');
    }
    this.move(sim);
  }

  get target(): Fix {
    return this.marks[this.index];
  }

  /** Update before sampling forces, including the moving source of the dust spiral. */
  move(sim: FluidSimEngine): void {
    const target = this.target;
    if (this.column) {
      const position = dustColumnAt(sim.simTime);
      target.x = this.column.x = position.x;
      target.z = this.column.z = position.z;
    } else if (this.binary) {
      this.available = this.binary.move(sim, target);
    }
  }

  step(sim: FluidSimEngine, player: AircraftState, impact: boolean): boolean {
    const f = flightOf(player);
    if (impact || player.decohered || player.aero.glocActive || sim.simTime - this.lastMark > 25) {
      this.index = 0;
    }
    if (!this.available || impact || player.decohered || player.aero.glocActive) return false;
    const { x, y, z, radius } = this.target;
    const p = player.pos;
    if (Math.hypot(p.x - x, p.y - y, p.z - z) > radius ||
        Math.hypot(p.x - player.prevPos.x, p.y - player.prevPos.y, p.z - player.prevPos.z) < 0.04) return false;

    switch (f.world) {
      case 'calibration':
        if ((player.flowSample.ridgeLift ?? 0) < 1) return false;
        break;
      case 'twin_mirrors':
        if (f.medium !== 'submerged' || f.depthM < 4 || player.vel.z >= 0) return false;
        break;
      case 'roche_slingshot':
        if ((player.aero.tidalSaddleFactor ?? 0) < 0.25 || (player.aero.binaryTidalStrength ?? 0) <= 0) return false;
        break;
      case 'grand_harmonic':
        if (player.flowSample.thermalUpdraft < 6 || sim.terrain.saltPlayaMaskAt(p.x, p.z) < 0.3) return false;
        break;
      case 'velvet_shear':
        if ((player.aero.waterfallProximity ?? 0) < 0.3) return false;
        break;
      case 'vulcan_caldera':
        if (player.flowSample.thermalUpdraft < 8) return false;
        break;
      case 'borealis_fjord':
        if (player.vel.z >= 0 || (player.aero.agl ?? 999) > 130) return false;
        break;
      case 'free_flight':
        if (player.vel.z <= 0) return false;
        break;
      default:
        assertNever(f.world, 'FlightWorld');
    }
    this.lastMark = sim.simTime;
    this.index = (this.index + 1) % this.marks.length;
    // Crew approaches can start directly on a survey line. They use the
    // moving targets for navigation, but the solo chart is earned in solo flight.
    return this.index === 0 && !f.chorus && discoverWorld(f.chart, f.world);
  }
}
