import type { FlightWorld } from '../flightMastery';
import type { TerrainField } from '../terrain';
import type { ParkourBotAction, ParkourCourse, ParkourWaypoint } from './parkourCoursesA';
import { resolveCoursePiece, type ParkourPieceKind, type ResolvedParkourPiece } from './parkourTypes';

interface Spur {
  side: -1 | 1;
  wall: 'wall' | 'ice_wall';
  entry: 'vault_rail' | 'vault_block' | 'hex_pillar';
  exit: 'springboard' | 'thermal_vent' | 'snow_cushion' | 'hex_pillar';
  finish: number;
}

// Side lanes leave the timed course's center line and checkpoints untouched.
// Their return pads sit inside jumping distance of the main line.
const spurs: Record<FlightWorld, Spur> = {
  calibration: { side: -1, wall: 'ice_wall', entry: 'vault_rail', exit: 'snow_cushion', finish: 32 },
  twin_mirrors: { side: -1, wall: 'wall', entry: 'vault_rail', exit: 'springboard', finish: 29 },
  roche_slingshot: { side: -1, wall: 'wall', entry: 'hex_pillar', exit: 'hex_pillar', finish: 35 },
  grand_harmonic: { side: -1, wall: 'wall', entry: 'vault_block', exit: 'hex_pillar', finish: 26 },
  velvet_shear: { side: 1, wall: 'wall', entry: 'vault_block', exit: 'springboard', finish: 30 },
  vulcan_caldera: { side: -1, wall: 'wall', entry: 'hex_pillar', exit: 'thermal_vent', finish: 23 },
  borealis_fjord: { side: 1, wall: 'ice_wall', entry: 'vault_rail', exit: 'snow_cushion', finish: 26 },
  free_flight: { side: 1, wall: 'ice_wall', entry: 'vault_block', exit: 'springboard', finish: 31 },
};

export function sideRoute(course: ParkourCourse, terrain: TerrainField): ResolvedParkourPiece[] {
  const { side, wall, entry, exit, finish } = spurs[course.world];
  const { startPos, startYaw, biome, world } = course;
  const sin = Math.sin(startYaw);
  const cos = Math.cos(startYaw);
  const ground = (x: number, z: number) => terrain.heightAt(x, z);
  const water = (x: number, z: number) => terrain.waterHeightAt(x, z);
  const lane: ResolvedParkourPiece[] = [];
  function add(kind: ParkourPieceKind, right: number, ahead: number, width: number, depth: number, top: number) {
    const def = {
      kind, x: startPos.x + side * right * cos - ahead * sin,
      z: startPos.z - side * right * sin - ahead * cos,
      width, depth, yaw: startYaw, biomeTag: biome,
      id: world + '_spur_' + lane.length,
      height: kind === 'ledge' ? 0.42 : kind === 'vault_rail' ? 0.14 : 0.3,
    };
    const probe = resolveCoursePiece(def, ground, water);
    const clearance = Math.max(0.15, top - probe.supportSurfaceY);
    const slab = kind === 'ledge' || kind === 'vault_rail';
    const piece = resolveCoursePiece({
      ...def, deckClearance: clearance, elevationOffset: slab ? clearance : 0,
      height: slab ? def.height : clearance,
    }, ground, water);
    lane.push(piece);
    return piece.deckY;
  }

  const ice = world === 'borealis_fjord';
  const launch = ice
    ? add('ledge', 7.4, 9.5, 4.8, 13, startPos.y)
    : add('ledge', 7.8, 10, 4.2, 10, startPos.y + 0.18);
  add(entry, 7.8, 12.5, 3, entry === 'vault_rail' ? 0.25 : 1.1, launch + 0.98);
  const gap = finish - 19;
  add(wall, 10, 15 + gap / 2, 0.8, gap + 2, launch + 4.4);
  // The shelf under the ice walls is deep water. Meet the edge of the
  // central pier so a missed kick has a recoverable landing. On the dune
  // follow the fall line down to a basalt step instead of launching uphill.
  const radius = world === 'calibration' ? 3 : world === 'borealis_fjord' ? 5 : 4.4;
  const drop = world === 'grand_harmonic' ? 5.8 : world === 'free_flight' ? 1.4 : 0.42;
  // Crampons accelerate the pilot to 13 m/s. Allow a full second of
  // runout on the fjord before committing to the next wall.
  const landing = add('ledge', (radius + 9.7) / 2, finish + (ice ? 7 : 0),
    9.7 - radius, ice ? 20 : 9, ice ? startPos.y : launch - drop);
  add(exit, 7.2, finish + (ice ? 10.5 : 0.5), 3.3, 2.5, landing + 0.24);
  if (world === 'twin_mirrors') {
    // Start above the reef. From rest a runner needs a 17 m run-up
    // before there is enough speed to plane across the sandbar.
    add('ledge', 0, 7.3, 2.35, 20.6, water(startPos.x, startPos.z) + .24);
  }
  return lane;
}

// First waypoint on the original line after taking the outside wall.
const rejoin: Record<FlightWorld, number> = {
  calibration: 3, twin_mirrors: 3, roche_slingshot: 5, grand_harmonic: 2,
  velvet_shear: 4, vulcan_caldera: 4, borealis_fjord: 2, free_flight: 5,
};

/** The timer, navigator and bots all use the same start, wall and landing. */
export function withSideRoute(course: ParkourCourse, terrain: TerrainField): ParkourCourse {
  const lane = sideRoute(course, terrain);
  const [deck, rail, wall, landing, exit, pier] = lane;
  const target = (piece: ResolvedParkourPiece, action: ParkourBotAction, radius: number, advance = 0): ParkourWaypoint => ({
    pieceId: piece.id, x: piece.x - advance * Math.sin(course.startYaw),
    y: piece.deckY, z: piece.z - advance * Math.cos(course.startYaw), action, radius,
  });
  const exitAction = exit.kind === 'springboard' || exit.kind === 'thermal_vent' ? exit.kind : 'jump';
  return {
    ...course,
    startPos: pier ? { ...course.startPos, y: pier.deckY } : course.startPos,
    pieces: [...course.pieces, ...lane],
    alternateWaypoints: [
      target(deck, 'jump', 3, -2.5), target(rail, 'vault', 2),
      target(wall, 'wall_run', 2), target(landing, 'ledge_grab', 3), target(exit, exitAction, 2.5),
      ...course.waypoints.slice(rejoin[course.world]),
    ],
  };
}
