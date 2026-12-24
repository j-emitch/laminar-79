import { pitchKeys } from '../hud/pitchGuidance';
import type { ChorusFlight } from '../sim/chorus';
import type { FlightWorld } from '../sim/flightMastery';
import type { CraftTierId } from '../sim/types';
import { REGION_NAMES } from './expedition';

type Row = [key: string, tip: string];

/** Printed on opening the board or changing worlds. No live target positions
 * on paper. Use the current sector, not the departure or queued craft. */
export function crewCard(world: FlightWorld, c: ChorusFlight, tier: CraftTierId, inverted: boolean) {
  const { up, down } = pitchKeys(inverted);
  const reverse = c.mode === 'reverse';
  const school = c.mode === 'practice';
  const rock: Row = ['A · D · A', 'Rock for 0.2 / 0.4 / 0.2 s. Cross level. Wait for a reply.'];
  const idle: Row = ['0  /  GLIDE', tier === 'sol_drifter'
    ? 'Cut at launch. In DIRECT, tap H for SAS timing.'
    : 'Cut at launch. Let the drive spool down.'];
  const rows: Row[] = [];
  switch (world) {
    case 'calibration':
      if (c.joined) {
        rows.push(rock, ['SALUTE', 'Below 700 m, settle close to Velvet. Hold level together.']);
      } else if (c.glide.exercise === 'ridge') {
        rows.push(idle, ['LIFT ×3', 'Link the slope and both plumes. Finish with a net gain.'],
          [tier === 'velvet_saucer' ? up + '  /  PULL' : 'A / D  /  BANK',
            tier === 'velvet_saucer' ? 'Pull in short strokes. Rest the rim between lifts.' : 'Bank toward the next core. Let the wing carry the turn.']);
      } else if (c.glide.crosswind) {
        rows.push(idle, ['4–9  /  STOPS', 'Hold the bracketed digit and tap the indicated direction.']);
        if (tier === 'stardust') {
          rows.push(['O  /  LIGHT', 'Use O for short strokes. Release for the roll.']);
          if (c.glide.jet !== 'light') {
            rows.push(['90°  /  [7] + ' + up, 'Open on [4] + ' + up + '. When +G clears, pull 0.50 s. Use live mark (≈249°).']);
          }
        }
        rows.push(['RETURN  /  0.2 s', 'Cross twice. Level within 2.5 m. TRK & HDG <4°. Keep >45 J/kg.']);
      } else {
        if (school && tier === 'stardust') {
          rows.push(idle, ['[4] + ' + up, 'Hold 4 and tap pull once. Release both.'],
            [down + '  /  PUSH', 'Time the crest push by hand. No digit.'],
            ['CATCH', 'If a digit appears, hold it and tap the direction. Add O for a light stroke.']);
          break;
        }
        rows.push(idle, [up + '  /  PULL', tier === 'velvet_saucer'
          ? 'Catch the first sink during spool-down.' : 'Pull into lift. Release and coast.'],
        [down + '  /  PUSH', 'Push over the crest. Return to entry height with more speed.']);
      }
      break;
    case 'twin_mirrors':
      if (reverse) {
        rows.push(['LAGOON', 'Follow Velvet at 100–220 m. Match speed over the water.']);
      } else {
        if (c.surf) rows.push(['SKIP', 'Ride the face at neutral pitch. Compare crest and trough.']);
        else {
          rows.push(['SHIFT + ' + down, 'Push through contact. Release and aim for the orange beacon.'],
            ['TOW  /  14 m', 'Stay under 65 m/s through the water. Hold for 0.2 s.']);
          if (c.openWater) rows.push(['0  /  HI-FI', 'Idle near the beacon. Stay inside the quiet speed limit.']);
          rows.push([up + '  /  VENT', 'Pull in rising water. Level off clear of the swell.']);
        }
        rows.push(tier === 'velvet_saucer' ? ['Q / E + SPACE', 'Slide across the current and vector up.']
          : tier === 'stardust' ? ['N + SPACE', 'Prime the ring. Catch the jet. Release to cool.']
          : ['SPACE', 'Tap the flaps to trade speed for lift.']);
      }
      break;
    case 'roche_slingshot':
      rows.push(['SPACE  /  JETS', 'Hold above 1,100 m. Shift accelerates. X brakes.'],
        ['Q / E  •  ' + up + ' / ' + down, 'Slide left / right. Rise / sink. Release Space to steer.'],
        ['MATCH', 'Both above 1,200 m. Stay 16–75 m apart. ΔV ≤3 m/s.'],
        reverse ? ['0  /  COAST', 'Trail Velvet. Cut power and release Space for a full second.']
          : ['5 SECONDS', 'Stop the spin. Brake before the pass and hold station.']);
      break;
    case 'grand_harmonic':
      if (c.glide.exercise === 'column') {
        rows.push(idle, ['SUN COLUMN', 'Rise 55 m. Keep 75% of your horizontal speed.']);
        if (tier === 'velvet_saucer') {
          rows.push([up + '  /  PULL', 'Pull for 0.48 s. Let go for half a second to settle the rim.'],
            [up + '  /  PULL', 'Pull again for 1.21 s. Release and ride the core.']);
        } else if (tier === 'stardust') {
          rows.push([up + '  /  PULL', 'Pull for 0.15 s on the way into the core.'],
            [down + '  /  PUSH', 'Push on exit. Follow the live timing (≈0.17 s).']);
        } else {
          rows.push([down + '  /  PUSH', 'Ride past the core. Push for 0.67 s to level off.']);
        }
        rows.push(['EXIT', 'Keep the wings level and vertical speed under 4 m/s.']);
      } else {
        rows.push(reverse ? ['WINGTIP', 'Trail Velvet. Find the rising edge beside the sinking core.']
          : ['D  /  ' + (tier === 'sol_drifter' ? '0.3 s' : '0.2 s'), 'Slide one span right. Release. Watch the mirror for a rock.'],
        ['WAKE', 'Match speed. Hold the rising edge for 1.2 s or more.'],
        ['ALIGN', 'Wait for SHARED. Widen the turn if Velvet sinks.'],
        ['DUST', 'Aim for 210 m. Climb in the moving column together.']);
      }
      break;
    case 'velvet_shear':
      if (!reverse) rows.push(rock, ['SHIFT  /  PASS', 'Let Velvet through. Tap power to steady the gap.']);
      rows.push(['MIST', 'Aim for 180 m altitude. Trail by 50 m. Fly through the spray.']);
      break;
    case 'free_flight':
      rows.push(['FORMATION', '15–79 m apart. Match height within 30 m. ΔV under 10 m/s.'],
        ['ICE  /  460–620 m', 'One second. Both drives cool, hull ≥40 and reserve over 35%.'],
        ['SEA  /  120–220 m', 'Two seconds. Choose the coast if either craft needs relief.']);
      break;
    case 'vulcan_caldera':
    case 'borealis_fjord':
      // Season II operates on the 6-world Chorus ring; keep bonus worlds safe without undefined lookups.
      break;
  }
  const home = world === 'calibration' && c.joined && (!reverse || (c.journey?.stamps.length ?? 0) > 1);
  if (!school && !home) {
    rows.push([reverse ? '180°  /  SOUTH' : '000°  /  NORTH', 'After the task, fly 900 m above 1,200 m. Dip to cross.']);
  }
  rows.push(['Y  /  RETRY', school ? 'Try a fresh line. Your rescue checkpoint stays safe.' : 'Regroup for another try. Wait for both pilots to recover.']);
  return { title: '02 // VELVET-01 · ' + (REGION_NAMES[world] ?? world).toUpperCase(), rows };
}

export function showCrewCard(board: HTMLElement, card?: ReturnType<typeof crewCard>) {
  const local = board.querySelector<HTMLElement>('[data-crew-card]')!;
  board.querySelector<HTMLElement>('[data-solo-card]')!.hidden = !!card;
  local.hidden = !card;
  if (!card) return;
  local.querySelector('h3')!.textContent = card.title;
  local.querySelector('dl')!.replaceChildren(...card.rows.map(([key, tip]) => {
    const row = document.createElement('div');
    const name = document.createElement('dt');
    const description = document.createElement('dd');
    name.textContent = key;
    description.textContent = tip;
    row.append(name, description);
    return row;
  }));
}
