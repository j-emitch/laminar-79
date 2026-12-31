import { columnDistance } from '../sim/surface/columnProfile';
import { CAPSULE_RADIUS, computeJumpSpeed, ROLL_PRE_WINDOW_SEC, ROLL_TRIGGER_VY } from '../sim/parkourEngine';
import type { WorldOBB } from '../sim/surface/parkourTypes';
import type { ParkourBotAction, ParkourCourse, ParkourWaypoint } from '../sim/surface/parkourCoursesA';

const hints: Record<ParkourBotAction | 'finish', [string, string]> = {
  run: ['Sprint', 'Shift'],
  jump: ['Jump', 'Space'],
  vault: ['Vault', 'Space'],
  wall_run: ['Wall run', 'Hold Space'],
  wall_climb: ['Climb', 'Hold Space'],
  wall_kick: ['Kick off', 'Tap Space'],
  ledge_grab: ['Mantle', 'Hold Space'],
  slide: ['Slide', 'C'],
  drop: ['Drop', 'Forward'],
  roll: ['Roll', 'C on landing'],
  springboard: ['Launch', 'Run over'],
  vine_swing: ['Catch vine', 'Hold Space'],
  thermal_vent: ['Updraft', 'Run through'],
  hydro_skip: ['Skip', 'C at water'],
  finish: ['Finish', ''],
};

interface Runner {
  runnerY?: number;
  runnerVy?: number;
  aglM?: number;
  swimming?: boolean;
  speedMps?: number;
  speedMs?: number;
  grounded?: boolean;
  hydroSkipping?: boolean;
  parkourVerb?: string;
}

interface Gate {
  x: number;
  z: number;
  at: number;
  vault?: WorldOBB;
  action: ParkourBotAction | 'finish';
}

// Measure along the course, so a switchback ahead doesn't look like the next jump.
function makeLine(course: ParkourCourse, waypoints: ParkourWaypoint[]): Gate[] {
  const gates: Gate[] = [{ x: course.startPos.x, z: course.startPos.z, action: 'run', at: 0 }];
  for (let i = 0; i <= waypoints.length; i++) {
    const wp = waypoints[i];
    // Bot waypoints can precede the actual rail by several metres.
    // Keep the cue on its solid face until the runner has crossed it.
    const vault = wp?.action === 'vault' ? course.pieces.find(p => p.id === wp.pieceId)?.obb : undefined;
    // Keep the catch prompt up between the takeoff stripe and the line.
    const vine = wp?.action === 'vine_swing' ? course.pieces.find(p => p.id === wp.pieceId) : undefined;
    const x = vault?.cx ?? vine?.x ?? wp?.x ?? course.finishPos.x;
    const z = vault?.cz ?? vine?.z ?? wp?.z ?? course.finishPos.z;
    const last = gates[gates.length - 1];
    const length = Math.hypot(x - last.x, z - last.z);
    const action = wp ? wp.action ?? 'run' : 'finish';
    if (length < .25) {
      last.action = action;
      last.vault = vault;
    } else {
      gates.push({ x, z, at: last.at + length, action, vault });
    }
  }
  return gates;
}

/** Read-only guidance for the two physical lines. Never changes velocity or grants a checkpoint. */
export class RouteGuide {
  private readonly direct: Gate[];
  private readonly wall: Gate[] | null;
  private readonly face = { nx: 0, nz: 0 };
  private nearestSq = Infinity;
  private along = 0;
  private segment = 1;
  readonly title: string;
  readonly branch: string;
  alternate = false;
  progress = 0;
  timing: '' | 'ahead' | 'set' | 'now' = '';
  action = '';
  binding = '';
  range = 0;
  bearing = 0;

  constructor(readonly course: ParkourCourse) {
    this.direct = makeLine(course, course.waypoints);
    this.wall = course.alternateWaypoints ? makeLine(course, course.alternateWaypoints) : null;
    this.title = course.name.split(' — ').pop()!;
    const wall = this.wall?.[1];
    const left = wall && (wall.x - course.startPos.x) * Math.cos(course.startYaw)
      - (wall.z - course.startPos.z) * Math.sin(course.startYaw) < 0;
    this.branch = !wall ? '' : left ? '← Wall line' : 'Wall line →';
  }

  private project(gates: Gate[], x: number, z: number, bias: number) {
    for (let i = 1; i < gates.length; i++) {
      const a = gates[i - 1], b = gates[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz)));
      const sq = (x - a.x - dx * t) ** 2 + (z - a.z - dz * t) ** 2 + bias;
      if (sq >= this.nearestSq) continue;
      this.nearestSq = sq;
      this.along = a.at + (b.at - a.at) * t;
      this.segment = i;
      this.alternate = gates === this.wall;
    }
  }

  private timeVault(box: WorldOBB, x: number, z: number, yaw: number, runner?: Runner) {
    if (runner?.grounded === false) return 'ahead';
    const y = runner?.runnerY ?? this.course.startPos.y;
    const speed = runner?.speedMps ?? runner?.speedMs ?? 0;
    const dx = box.cx - x, dz = box.cz - z;
    const u = dx * box.rx + dz * box.rz, v = dx * box.fx + dz * box.fz;
    let du = u - Math.max(-box.hx, Math.min(box.hx, u));
    let dv = v - Math.max(-box.hz, Math.min(box.hz, v));
    if (box.profile) {
      const depth = Math.max(0, columnDistance(box.profile, -u, -v, this.face));
      du = -depth * this.face.nx;
      dv = -depth * this.face.nz;
    }
    const gap = Math.hypot(du, dv);
    const toward = -(Math.sin(yaw - box.yaw) * du + Math.cos(yaw - box.yaw) * dv);
    if (toward < gap * .45) return 'ahead';
    if (speed < 3) return gap < CAPSULE_RADIUS + .16 ? 'now' : 'ahead';
    // A jump can still catch the rail while its top is 35 cm above the
    // boots. Estimate the time to reach that height on the rising arc.
    const g = Math.max(1, this.course.gravityMs2);
    const push = computeJumpSpeed(g);
    // Leave a little height for the final physics step into contact.
    const lift = Math.max(0, box.cy + box.hy - y - .48);
    const time = (push - Math.sqrt(Math.max(0, push ** 2 - 2 * g * lift))) / g;
    const approach = speed * toward / Math.max(.01, gap);
    const reach = CAPSULE_RADIUS + .65 + approach * Math.min(.135, time);
    if (gap <= reach) return 'now';
    return gap < reach + approach * .24 ? 'set' : 'ahead';
  }

  update(x: number, z: number, yaw: number, swinging: boolean, runner?: Runner): boolean {
    const skipping = runner?.hydroSkipping;
    const vaulting = runner?.parkourVerb === 'speed_vault' || runner?.parkourVerb === 'kong_vault';
    this.nearestSq = Infinity;
    this.project(this.direct, x, z, 0);
    // Suppress flicker between the branches at the common start and merge.
    if (this.wall) this.project(this.wall, x, z, 2.25);
    if (this.nearestSq > 24 * 24) return false;
    const line = this.alternate && this.wall ? this.wall : this.direct;
    const last = line.length - 1;
    this.progress = Math.round(100 * this.along / line[last].at);
    let i = this.segment;
    while (i < last) {
      const gate = line[i], next = line[i + 1];
      const gap = gate.at - this.along;
      // A stopped runner is still half a metre short of the rail centre.
      // Keep the vault binding visible until the pilot actually crosses it.
      if ((vaulting && gate.vault && gap < 3) || gap < (gate.action === 'vault' ? .05 : 1) || (gate.action === 'run' && next.at - this.along < 21)
        || (gate.action === 'hydro_skip' && next.action === 'hydro_skip')) {
        i++;
      } else break;
    }
    const target = line[i];
    const dx = target.x - x, dz = target.z - z;
    const hint = hints[target.action];
    this.timing = swinging ? '' : skipping ? 'now' : target.vault
      ? this.timeVault(target.vault, x, z, yaw, runner) : '';
    this.action = swinging ? 'Release' : skipping ? 'Skip jump' : hint[0];
    const gapExit = target.vault && line[i + 1]?.action === 'jump' && line[i + 1].at - target.at < 9;
    this.binding = swinging ? 'Let go of Space' : skipping ? 'Space' : gapExit ? 'Hold Space' : hint[1];
    this.range = Math.round(Math.hypot(dx, dz));
    this.bearing = Math.round((Math.atan2(dx, -dz) + yaw) * 180 / Math.PI);

    if (swinging && runner?.runnerVy !== undefined) {
      // Allow for reaction time just before the lowest point. Releasing
      // on the upswing carries the runner to the next catch.
      const rising = runner.runnerVy > -2;
      this.timing = rising ? 'now' : 'set';
      this.action = rising ? 'Release' : 'Swing';
      this.binding = rising ? 'Let go of Space' : 'Hold Space';
    } else if (runner?.grounded === false && (runner.runnerVy ?? 0) < -2 &&
        !skipping && !runner.swimming && !vaulting && !swinging &&
        target.action !== 'vine_swing' && target.action !== 'hydro_skip' &&
        (!runner.parkourVerb || runner.parkourVerb === 'none')) {
      const vy = runner.runnerVy!;
      const gravity = Math.max(1, this.course.gravityMs2);
      const impact = Math.sqrt(vy * vy + 2 * gravity * (runner.aglM ?? 0));
      const time = (vy + impact) / gravity;
      if (impact >= -ROLL_TRIGGER_VY && time > 0 && time < ROLL_PRE_WINDOW_SEC + .28) {
        this.timing = time <= ROLL_PRE_WINDOW_SEC ? 'now' : 'set';
        this.action = 'Roll';
        this.binding = 'C on landing';
        this.range = Math.round(time * (runner.speedMps ?? runner.speedMs ?? 0));
      }
    }
    return true;
  }
}
