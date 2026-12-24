import { pitchText, stallAction } from './pitchGuidance';
import { clamp } from '../sim/math';

export type DirectiveTone = 'cyan' | 'gold' | 'violet' | 'crimson';
export type DirectiveStage = 'idle' | 'hero' | 'docked';
export type DirectiveCategory =
  | 'WORLD ENTRY'
  | 'FLIGHT DIRECTIVE'
  | 'GRAVITY MANEUVER'
  | 'EMERGENCY RECOVERY'
  | 'SORTIE COMPLETE';

export type InsightCategory = 'PILOT TECH' | 'WORLD PHYSICS' | 'GRAVITY MASTERY';

export interface ActiveDirectiveView {
  visible: boolean;
  stage: DirectiveStage;
  suppressedByHazard: boolean;
  tone: DirectiveTone;
  category: DirectiveCategory;
  headline: string;
  body: string;
  keyHint: string;
  dockLabel: string;
  progress: number; // 0..1 remaining hero time ratio
}

export interface ActiveInsightView {
  visible: boolean;
  id: string;
  tone: DirectiveTone;
  category: InsightCategory;
  headline: string;
  body: string;
  keyHint: string;
  progress: number; // 0..1 remaining display ratio
}

export interface DirectiveSnapshot {
  directive: ActiveDirectiveView;
  insight: ActiveInsightView;
}

export interface EncounterDirectiveSeed {
  encounterId: string;
  title: string;
  planetName: string;
  hasOrbitingMoons: boolean;
  rivalCount: number;
  calibrationGateCount: number;
  isExpedition?: boolean;
}

export interface DirectiveFrameInput {
  simTime: number;
  encounterId: string;
  activeHazard: boolean;
  terrainHazard: boolean;
  overGHazard: boolean;
  // Calibration state
  calibrationGateIndex: number; // -1 if not calibration or all passed
  calibrationGateTotal: number;
  calibrationGateKind: string;
  calibrationGateLabel: string;
  calibrationComplete: boolean;
  // Combat / Mission state
  aliveRivals: number;
  initialRivals: number;
  // Propulsion & Apex movement tech
  throttleLever: number;
  recentThrottleDetent: boolean;
  boostOverheated: boolean;
  whipWindowSec: number;
  recentWhipCarve: boolean;
  // Two-stage High-G & Physiology
  gLoad: number;
  greyoutLevel: number;
  cerebralPerfusion: number;
  glocActive: boolean;
  alocRecovery: number;
  recentGlocWakeUp: boolean;
  isStalled: boolean;
  alpha?: number;
  invertPitch?: boolean;
  // Gravity & Atmosphere
  localG: number;
  oberthWindow: number;
  oberthMultiplier: number;
  tidalSaddle: number;
  slingshotChain: number;
  recentSlingshot: boolean;
  dominantBodyName: string;
  groundEffect: number;
  soarBoostPulse: number;
  leewardRotor: number;
  icingFactor: number;
  antiIceEnabled: boolean;
  agl: number;
  agsmActive?: boolean;
  pilotStamina?: number;
  reentryHeatFactor?: number;
  karmanFraction?: number;
  maxQFactor?: number;
  targetWorldLabel?: string;
  flowChainRank?: number;
  lastSkillSequence?: string;
  timingGrade?: '' | 'CLEAN' | 'PERFECT';
  atmosphereLayer?: 'TROPOSPHERE' | 'STRATOSPHERE' | 'MESOSPHERE' | 'EXOSPHERE';
  entryCorridor?: 'OPTIMAL' | 'STEEP' | 'SHALLOW';
  breakoutDeltaVMs?: number;
  motorSteadiness?: number;
  isExpedition?: boolean;
}

interface WorldArrivalBrief {
  headline: string;
  body: string;
  keyHint: string;
  dockLabel: string;
  tone: DirectiveTone;
}

const WORLD_ARRIVAL_BRIEFS: Record<string, WorldArrivalBrief> = {
  calibration: {
    headline: 'AURELIA-79 // LAMINAR FLIGHT CHECK',
    body: 'Fly through the 5 golden rings to calibrate persistent throttle, level trim, dynamic soaring & Magnus discs.',
    keyHint: '[SHIFT/X] THROTTLE • [T/G] TRIM • [N/CTRL/RMB] BOOST',
    dockLabel: 'GATE 1: ALIGN FPM & TRIM LEVEL',
    tone: 'cyan',
  },
  velvet_shear: {
    headline: 'CALYPSO-4 // RAINFOREST KARST VENTURI',
    body: 'Thread mist-veiled karst spires & river canyons — ride Venturi airflow surges to out-turn Velvet Shear.',
    keyHint: '[SPACE] VERB • [N/CTRL/RMB] BOOST • [F] LOCK',
    dockLabel: 'RIDE KARST VENTURI • ENGAGE VELVET SHEAR',
    tone: 'cyan',
  },
  twin_mirrors: {
    headline: 'PELAGIA-54 // OCEAN SWELLS & TWIN MOONS',
    body: 'Skim ocean swells in Ground Effect for free Boost harvest, or climb into twin-moon gravity wells overhead.',
    keyHint: '[N/CTRL/RMB] BOOST • [K] MAGNUS DISC • [F] LOCK',
    dockLabel: 'SKIM OCEAN SWELLS • DECOHERE TWIN MIRRORS',
    tone: 'cyan',
  },
  grand_harmonic: {
    headline: 'SAHARA-PRIME // HYPERION 1.28G FINALE',
    body: 'Heavy 1.28g gravity amplifies turns beneath Skylab & Chronos-79 — surf desert thermals & guard >7.5G perfusion!',
    keyHint: '[SHIFT/X] POWER • [N/CTRL/RMB] BOOST • [F] LOCK',
    dockLabel: 'CONFRONT GRAND HARMONIC • HARVEST CHRONOS-79',
    tone: 'gold',
  },
  roche_slingshot: {
    headline: 'ORION-79 // ROCHE BINARY SLINGSHOT',
    body: 'Skim Castor-79’s golden periapsis ring & fire BOOST for 2× Oberth ΔV — hop to Pollux-79 for Binary Chain!',
    keyHint: '[N/CTRL/RMB] BOOST • [F] LOCK PERIAPSIS-79',
    dockLabel: 'CHAIN CASTOR-79 ↔ POLLUX-79 SLINGSHOTS',
    tone: 'gold',
  },
  vulcan_caldera: {
    headline: 'VULCAN-79 // OBSIDIAN CALDERA & PLUMES',
    body: 'Superheated magma vents blast upward between obsidian spires. Engage [U] AGSM brace in high-G carves & surf thermal plumes!',
    keyHint: '[U] AGSM BRACE • [SPACE] VERB • [N/CTRL/RMB] BOOST',
    dockLabel: 'RIDE CALDERA PLUMES • ENGAGE IGNIS-01',
    tone: 'gold',
  },
  borealis_fjord: {
    headline: 'BOREALIS-9 // AURORA FJORD & GLACIAL ARCHES',
    body: 'Dense sub-zero fjord air rewards crisp carving. Manage [I] anti-ice, thread ice arches & outmaneuver VAPOR-79!',
    keyHint: '[I] ANTI-ICE • [SPACE] VERB • [N/CTRL/RMB] BOOST',
    dockLabel: 'THREAD ICE ARCHES • ENGAGE VAPOR-79',
    tone: 'cyan',
  },
  free_flight: {
    headline: 'GAIA-79 // GRAND PLANETARY TRAVERSE',
    body: 'Explore glacial cirques, jungle tepuis, desert ergs, coral atolls & twin moons Kepler-79A/B at your own pace.',
    keyHint: '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [V] PURE FLOW',
    dockLabel: 'EXPLORE GAIA-79 • MASTER FLOW & GRAVITY',
    tone: 'cyan',
  },
};

const EXPEDITION_ARRIVAL_BRIEFS: Record<string, WorldArrivalBrief> = {
  calibration: {
    headline: 'AURELIA-79 // EXPEDITION SURVEY',
    body: 'Chart alpine mesas & wave thermals under Vesper-79 — skim low for Ground Effect & climb past Kármán for orbital transit.',
    keyHint: '[SHIFT/X] THROTTLE • [T/G] TRIM • [N/CTRL/RMB] BOOST',
    dockLabel: 'CHART AURELIA-79 • CLIMB TO KÁRMÁN FOR TRANSIT',
    tone: 'cyan',
  },
  velvet_shear: {
    headline: 'CALYPSO-4 // KARST EXPEDITION',
    body: 'Carve mist-veiled karst spires, cenote thermals & river canyons beneath Phobos-54 — ride Venturi outflow to build airspeed.',
    keyHint: '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [V] PURE FLOW',
    dockLabel: 'SURVEY CALYPSO-4 • RIDE KARST VENTURI & THERMALS',
    tone: 'cyan',
  },
  twin_mirrors: {
    headline: 'PELAGIA-54 // OCEAN EXPEDITION',
    body: 'Skim ocean swells & basalt sea-arches in Ground Effect, ride caldera vent updrafts, or climb between twin moons Mirror-I & Mirror-II.',
    keyHint: '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [T/G] TRIM',
    dockLabel: 'SKIM PELAGIA-54 • EXPLORE TWIN MOON WELLS',
    tone: 'cyan',
  },
  grand_harmonic: {
    headline: 'SAHARA-PRIME // 1.28G EXPEDITION',
    body: 'Heavy 1.28g gravity shapes every turn beneath Chronos-79 — surf desert erg thermals & guard high-G perfusion with [U] AGSM brace.',
    keyHint: '[SHIFT/X] POWER • [U] AGSM • [N/CTRL/RMB] BOOST',
    dockLabel: 'TRAVERSE SAHARA-PRIME • SURF DESERT THERMALS',
    tone: 'gold',
  },
  roche_slingshot: {
    headline: 'ORION-79 // BINARY EXPEDITION',
    body: 'Ride tidal ridge thermals & skim Castor-79 and Pollux-79 periapsis shells — fire Boost deep in each moon well for Oberth ΔV.',
    keyHint: '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [ / ] TARGET',
    dockLabel: 'CHART ORION-79 • CHAIN CASTOR & POLLUX WELLS',
    tone: 'gold',
  },
  vulcan_caldera: {
    headline: 'VULCAN-79 // CALDERA EXPEDITION',
    body: 'Spiral up 24 m/s magma vent plumes between obsidian spires under Pyre-79 — use [U] AGSM brace during tight high-G climbs.',
    keyHint: '[U] AGSM BRACE • [N/CTRL/RMB] BOOST • [ / ] TARGET',
    dockLabel: 'RIDE CALDERA VENTS • SURVEY VULCAN-79',
    tone: 'gold',
  },
  borealis_fjord: {
    headline: 'BOREALIS-9 // AURORA EXPEDITION',
    body: 'Glide beneath aurora curtains & Glacia-9 through glacial arches and katabatic shear — manage [I] anti-ice in sub-zero air.',
    keyHint: '[I] ANTI-ICE • [N/CTRL/RMB] BOOST • [ / ] TARGET',
    dockLabel: 'THREAD BOREALIS-9 ARCHES • MANAGE ANTI-ICE',
    tone: 'cyan',
  },
  free_flight: {
    headline: 'GAIA-79 // PLANETARY EXPEDITION',
    body: 'Cross alpine ridges, jungle tepuis, desert ergs & ocean squalls beneath twin moons Kepler-79A & Kepler-79B at your own pace.',
    keyHint: '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [V] PURE FLOW',
    dockLabel: 'EXPLORE GAIA-79 • CHART ALL BIOMES & MOONS',
    tone: 'cyan',
  },
};

interface CalibrationGateBrief {
  headline: string;
  body: string;
  keyHint: string;
  dockLabel: string;
}

const CALIBRATION_GATE_BRIEFS: Record<string, CalibrationGateBrief> = {
  bank: {
    headline: 'GATE 02 // BANK RIGHT',
    body: 'Roll right to match the chevron. Ease off as the ring lines up.',
    keyHint: '[D] ROLL RIGHT',
    dockLabel: 'GATE 02 • [D] MATCH THE BANK',
  },
  soar: {
    headline: 'GATE 03 // DYNAMIC WIND-SHEAR SOARING',
    body: 'Pull smoothly up through the shimmering wind-shear altitude to harvest free airspeed and Flow Momentum.',
    keyHint: '[{up}] PULL CLIMB • WATCH SHEAR RIBBONS',
    dockLabel: 'GATE 3: CLIMB ACROSS SHEAR FLOOR',
  },
  ridge: {
    headline: 'GATE 04 // BOUNDARY LAYER & STALL RECOVERY',
    body: 'Watch α on the left rail. If you stall in the climb, ease the nose down [{down}] and center.',
    keyHint: '[{down}] UNLOAD CLIMB • [I] ANTI-ICE IF ICING',
    dockLabel: 'GATE 4: HOLD LAMINAR FLOW & CLEAR RIDGE',
  },
  disc: {
    headline: 'GATE 05 // MAGNUS HARMONIC DISC',
    body: 'Tap [K] or [ENTER] on the golden beat tick to launch a spinning Magnus disc cleanly through the final gate.',
    keyHint: '[K / ENTER] FIRE MAGNUS DISC',
    dockLabel: 'GATE 5: FIRE MAGNUS DISC ON BEAT',
  },
};

interface InsightDef {
  id: string;
  category: InsightCategory;
  tone: DirectiveTone;
  headline: string;
  body: string;
  keyHint: string;
  durationSec: number;
}

const INSIGHT_CATALOG: Record<string, InsightDef> = {
  persistent_throttle: {
    id: 'persistent_throttle',
    category: 'PILOT TECH',
    tone: 'cyan',
    headline: 'PERSISTENT THROTTLE QUADRANT',
    body: 'Power stays locked where you set it (IDLE / CRUISE / MIL / MAX). Double-tap [X] anytime for silent glide.',
    keyHint: '[SHIFT / X] SET POWER • [2× X] IDLE GLIDE',
    durationSec: 6.2,
  },
  boost_overheat: {
    id: 'boost_overheat',
    category: 'PILOT TECH',
    tone: 'crimson',
    headline: 'BOOST CAPACITOR OVERHEATED',
    body: 'Thermal lockout clears above 24% charge. Skim Ground Effect, shear layers, or Tidal Saddles to cool faster!',
    keyHint: 'HARVEST GROUND EFFECT / SHEAR TO COOL',
    durationSec: 5.8,
  },
  apex_whip_carve: {
    id: 'apex_whip_carve',
    category: 'PILOT TECH',
    tone: 'gold',
    headline: 'APEX WHIP-CARVE PRIMED',
    body: 'Rolling out of a hard 3G+ carve primes your capacitor — fire BOOST right on roll-out for an instant snap-surge!',
    keyHint: '[N/CTRL/RMB] BOOST • SNAP WHIP-CARVE',
    durationSec: 6.2,
  },
  high_g_adrenaline: {
    id: 'high_g_adrenaline',
    category: 'PILOT TECH',
    tone: 'gold',
    headline: 'HIGH-G ADRENALINE BAND (3.2–7.5G)',
    body: 'Carving hard in the gold band is pure visceral rush with zero blackout. Only sustained >7.5G drains perfusion.',
    keyHint: 'WATCH RIGHT-RAIL PERF BAR ABOVE 7.5G',
    durationSec: 6.0,
  },
  ultra_g_greyout: {
    id: 'ultra_g_greyout',
    category: 'PILOT TECH',
    tone: 'crimson',
    headline: 'ULTRA-G GREYOUT — PERFUSION DRAINING',
    body: 'Relax the pull. If the seat stays above 7.5G, ease the nose down [{down}] to restore perfusion.',
    keyHint: '[{down}] EASE POSITIVE LOAD',
    durationSec: 5.5,
  },
  agsm_brace_tech: {
    id: 'agsm_brace_tech',
    category: 'PILOT TECH',
    tone: 'gold',
    headline: 'AGSM ANTI-G STRAINING MANEUVER',
    body: 'Hold [U] in sustained high-G carves for +1.4G tolerance & -38% perfusion drain while muscular stamina lasts.',
    keyHint: '[U] HOLD AGSM BRACE',
    durationSec: 5.8,
  },
  oberth_boost_physics: {
    id: 'oberth_boost_physics',
    category: 'GRAVITY MASTERY',
    tone: 'gold',
    headline: 'OBERTH EFFECT PERIAPSIS WINDOW',
    body: 'Firing Boost deep inside a moon’s gravity well multiplies kinetic ΔV up to 2.2×. Exit tangent to sling faster!',
    keyHint: '[N/CTRL/RMB] BOOST • BURN AT PERIAPSIS',
    durationSec: 6.5,
  },
  karman_breakout_climb: {
    id: 'karman_breakout_climb',
    category: 'GRAVITY MASTERY',
    tone: 'cyan',
    headline: 'APPROACHING KÁRMÁN BREAKOUT',
    body: 'Climb past atmospheric breakout & align toward any orbital planet beacon to transit between all 8 worlds.',
    keyHint: '[ / ] CYCLE TARGET WORLD • CLIMB TO CROSS',
    durationSec: 6.2,
  },
  reentry_heat_manage: {
    id: 'reentry_heat_manage',
    category: 'WORLD PHYSICS',
    tone: 'crimson',
    headline: 'AEROTHERMAL RE-ENTRY PLASMA',
    body: 'High-speed compression is heating the canopy. Level wings & shallow your dive angle before pulling hard G.',
    keyHint: 'SHALLOW DIVE • MODULATE POWER',
    durationSec: 5.6,
  },
  steep_entry_corridor: {
    id: 'steep_entry_corridor',
    category: 'WORLD PHYSICS',
    tone: 'crimson',
    headline: 'STEEP RE-ENTRY CORRIDOR',
    body: 'Entry angle is too steep — heat and structural load spike sharply. Lift the nose gently to re-enter the optimal band.',
    keyHint: 'SHALLOW ENTRY • HOLD OPTIMAL CORRIDOR',
    durationSec: 5.4,
  },
  kinetic_flow_chain: {
    id: 'kinetic_flow_chain',
    category: 'PILOT TECH',
    tone: 'gold',
    headline: 'APEX KINETIC CHAIN ACTIVE',
    body: 'Link Whip-Carves, Snap-Strafes, Hydro-Skims, Arch Threads & Orbital Apex climbs up to ×5 for speed & boost surges!',
    keyHint: 'CHAIN MANEUVERS BEFORE TIMER DECAYS',
    durationSec: 5.8,
  },
  tidal_saddle_physics: {
    id: 'tidal_saddle_physics',
    category: 'GRAVITY MASTERY',
    tone: 'violet',
    headline: 'L1 TIDAL ZERO-G SADDLE POCKET',
    body: 'Overhead moon gravity cancels planetary weight here! Pull weightless flips with zero stall & passive Boost charge.',
    keyHint: 'SURF MICRO-G POCKET TO RECHARGE BOOST',
    durationSec: 6.5,
  },
  ground_effect_harvest: {
    id: 'ground_effect_harvest',
    category: 'WORLD PHYSICS',
    tone: 'gold',
    headline: 'WIESELSBERGER GROUND EFFECT',
    body: 'Skimming 12–38m above terrain or water compresses wingtip vortices: -42% induced drag & free Boost harvest!',
    keyHint: 'SKIM LOW TO BUILD SPEED & BOOST',
    durationSec: 6.0,
  },
  leeward_rotor_escape: {
    id: 'leeward_rotor_escape',
    category: 'WORLD PHYSICS',
    tone: 'crimson',
    headline: 'LEEWARD MOUNTAIN ROTOR SINK',
    body: 'Downwind mountain ridges curl air downward into turbulent sink. Bank toward sunlit windward slopes or Boost clear.',
    keyHint: '[A/D] BANK CLEAR • [N/CTRL/RMB] BOOST',
    durationSec: 5.8,
  },
  pitot_anti_ice: {
    id: 'pitot_anti_ice',
    category: 'WORLD PHYSICS',
    tone: 'cyan',
    headline: 'AIRFRAME & PITOT ICING DETECTED',
    body: 'Sub-zero clouds freeze airspeed sensors & add drag. Toggle [I] Bleed Anti-Ice (-8% thrust) or descend warmer.',
    keyHint: '[I] TOGGLE BLEED ANTI-ICE',
    durationSec: 6.0,
  },
  dynamic_soar_shear: {
    id: 'dynamic_soar_shear',
    category: 'WORLD PHYSICS',
    tone: 'gold',
    headline: 'DYNAMIC WIND-SHEAR SOARING',
    body: 'Climbing or diving cleanly across wind-shear strata extracts free kinetic energy & stacks Flow Momentum ×3!',
    keyHint: 'CARVE ACROSS SHEAR BANDS FOR FLOW',
    durationSec: 6.0,
  },
};

export function createDirectiveSnapshot(): DirectiveSnapshot {
  return {
    directive: {
      visible: false,
      stage: 'idle',
      suppressedByHazard: false,
      tone: 'cyan',
      category: 'WORLD ENTRY',
      headline: '',
      body: '',
      keyHint: '',
      dockLabel: '',
      progress: 0,
    },
    insight: {
      visible: false,
      id: '',
      tone: 'cyan',
      category: 'PILOT TECH',
      headline: '',
      body: '',
      keyHint: '',
      progress: 0,
    },
  };
}

/**
 * Pure-TS, DOM-free, zero-GC Attention-Tiered HUD Director.
 * Arbitrates:
 *  - Tier 0: Critical Hazards (GPWS/STALL/ULTRA-G/G-LOC — suppresses Tier 1 Hero & Tier 2 Insights)
 *  - Tier 1: Dominant Directives (World Arrival, Calibration Gate transitions, Gravity/Tidal zones, G-LOC wake-up)
 *            which appear dominantly in `hero` stage then smoothly dock to `docked` compact objective strip.
 *  - Tier 2: Non-repeating contextual Pilot Tech & World Physics Coaching Insights with strict anti-spam cooldowns.
 */
export class DirectiveDirector {
  private readonly snapshot: DirectiveSnapshot = createDirectiveSnapshot();

  // Tier 1 directive timers & tracking
  private inverted = false;
  private bodyTemplate = '';
  private hintTemplate = '';
  private heroTimer = 0;
  private heroDuration = 4.6;
  private stickyDockLabel = '';
  private stickyDockTone: DirectiveTone = 'cyan';
  private stickyDockCategory: DirectiveCategory = 'FLIGHT DIRECTIVE';

  // State transition trackers (zero-GC)
  private encounterElapsed = 0;
  private lastCalibrationGateIdx = -2;
  private announcedCalibrationComplete = false;
  private announcedMissionClear = false;
  private lastZoneOberthTime = -999;
  private lastZoneSaddleTime = -999;
  private lastZoneChainTime = -999;
  private lastGlocDirectiveTime = -999;
  private prevSlingshotChain = 0;

  // Tier 2 insight tracking (non-repeating per sortie + global anti-spam cooldown)
  private readonly shownInsights = new Set<string>();
  private insightTimer = 0;
  private insightDuration = 6.0;
  private insightCooldown = 7.0;

  public resetForEncounter(seed: EncounterDirectiveSeed): void {
    this.encounterElapsed = 0;
    this.lastCalibrationGateIdx = seed.calibrationGateCount > 0 ? 0 : -1;
    this.announcedCalibrationComplete = false;
    this.announcedMissionClear = false;
    this.lastZoneOberthTime = -999;
    this.lastZoneSaddleTime = -999;
    this.lastZoneChainTime = -999;
    this.lastGlocDirectiveTime = -999;
    this.prevSlingshotChain = 0;

    this.shownInsights.clear();
    this.insightTimer = 0;
    this.insightCooldown = 7.0;
    this.snapshot.insight.visible = false;
    this.snapshot.insight.id = '';
    this.snapshot.insight.progress = 0;

    const preset = seed.isExpedition
      ? EXPEDITION_ARRIVAL_BRIEFS[seed.encounterId]
      : WORLD_ARRIVAL_BRIEFS[seed.encounterId];
    if (preset) {
      this.stickyDockLabel = preset.dockLabel;
      this.stickyDockTone = preset.tone;
      this.stickyDockCategory = 'WORLD ENTRY';
      this.triggerDirective(
        'WORLD ENTRY',
        preset.tone,
        preset.headline,
        preset.body,
        preset.keyHint,
        preset.dockLabel,
        5.2
      );
    } else {
      const cleanPlanet = (seed.planetName || 'SECTOR-79').split('//')[0].trim().toUpperCase();
      const headline = `${cleanPlanet} // ${(seed.title || (seed.isExpedition ? 'EXPEDITION' : 'SORTIE')).toUpperCase()}`;
      const body = seed.hasOrbitingMoons
        ? 'Use overhead moon gravity wells for Oberth Boost slingshots & maintain high-flow airspeed.'
        : !seed.isExpedition && seed.rivalCount > 0
          ? 'Lock rivals in your forward resonance cone [F] and use Apex Whip-Carve Boost [N/CTRL/RMB] to out-maneuver.'
          : 'Explore living thermals, wind-shear layers, and ground-effect valleys.';
      const keyHint =
        !seed.isExpedition && seed.rivalCount > 0
          ? '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [F] LOCK'
          : '[SHIFT/X] THROTTLE • [N/CTRL/RMB] BOOST • [T/G] TRIM';
      const dockLabel =
        !seed.isExpedition && seed.rivalCount > 0
          ? `ENGAGE ${seed.rivalCount} RIVAL${seed.rivalCount > 1 ? 'S' : ''}`
          : `EXPLORE ${cleanPlanet}`;
      this.stickyDockLabel = dockLabel;
      this.stickyDockTone = 'cyan';
      this.stickyDockCategory = 'WORLD ENTRY';
      this.triggerDirective('WORLD ENTRY', 'cyan', headline, body, keyHint, dockLabel, 5.0);
    }
  }

  public getSnapshot(): DirectiveSnapshot {
    return this.snapshot;
  }

  public update(input: DirectiveFrameInput, rawDt: number): DirectiveSnapshot {
    const dt = Number.isFinite(rawDt) ? clamp(rawDt, 0, 0.25) : 0;
    this.encounterElapsed += dt;
    // A paused pitch-mode change must also update already scheduled messages.
    if (this.inverted !== !!input.invertPitch) {
      this.inverted = !!input.invertPitch;
      this.snapshot.directive.body = pitchText(this.bodyTemplate, this.inverted);
      this.snapshot.directive.keyHint = pitchText(this.hintTemplate, this.inverted);
      const insight = this.snapshot.insight;
      const def = INSIGHT_CATALOG[insight.id];
      if (def) {
        insight.body = pitchText(def.body, this.inverted);
        insight.keyHint = pitchText(def.keyHint, this.inverted);
      }
    }

    // Sanitize ALL numeric inputs up front so NaN/Infinity can NEVER leak into HUD text or timers
    const simTime = Number.isFinite(input.simTime) ? input.simTime : this.encounterElapsed;
    const calGateIdx = Number.isFinite(input.calibrationGateIndex)
      ? Math.trunc(input.calibrationGateIndex)
      : -1;
    const calGateTotal = Number.isFinite(input.calibrationGateTotal)
      ? Math.max(1, Math.trunc(input.calibrationGateTotal))
      : 1;
    const aliveRivals = Number.isFinite(input.aliveRivals)
      ? Math.max(0, Math.trunc(input.aliveRivals))
      : 0;
    const initialRivals = Number.isFinite(input.initialRivals)
      ? Math.max(0, Math.trunc(input.initialRivals))
      : 0;
    const throttleLever = Number.isFinite(input.throttleLever) ? clamp(input.throttleLever, 0, 1) : 0;
    const gLoad = Number.isFinite(input.gLoad) ? input.gLoad : 1;
    const greyout = Number.isFinite(input.greyoutLevel) ? clamp(input.greyoutLevel, 0, 1) : 0;
    const perfusion = Number.isFinite(input.cerebralPerfusion)
      ? clamp(input.cerebralPerfusion, 0, 1)
      : 1;
    const alocRec = Number.isFinite(input.alocRecovery) ? clamp(input.alocRecovery, 0, 1) : 0;
    const localG = Number.isFinite(input.localG) ? clamp(input.localG, 0, 4) : 1;
    const oberthWin = Number.isFinite(input.oberthWindow) ? clamp(input.oberthWindow, 0, 1) : 0;
    const oberthMult = Number.isFinite(input.oberthMultiplier) ? clamp(input.oberthMultiplier, 1, 3) : 1;
    const tidalSaddle = Number.isFinite(input.tidalSaddle) ? clamp(input.tidalSaddle, 0, 1) : 0;
    const slingChain = Number.isFinite(input.slingshotChain)
      ? Math.max(0, Math.floor(input.slingshotChain))
      : 0;
    const whipWin = Number.isFinite(input.whipWindowSec) ? Math.max(0, input.whipWindowSec) : 0;
    const groundEff = Number.isFinite(input.groundEffect) ? clamp(input.groundEffect, 0, 1) : 0;
    const soarPulse = Number.isFinite(input.soarBoostPulse) ? clamp(input.soarBoostPulse, 0, 1) : 0;
    const leeRotor = Number.isFinite(input.leewardRotor) ? clamp(input.leewardRotor, 0, 1) : 0;
    const icing = Number.isFinite(input.icingFactor) ? clamp(input.icingFactor, 0, 1) : 0;
    const agl = Number.isFinite(input.agl) ? Math.max(0, input.agl) : 200;
    const reentryHeat =
      typeof input.reentryHeatFactor === 'number' && Number.isFinite(input.reentryHeatFactor)
        ? clamp(input.reentryHeatFactor, 0, 1)
        : 0;
    const karmanFrac =
      typeof input.karmanFraction === 'number' && Number.isFinite(input.karmanFraction)
        ? clamp(input.karmanFraction, 0, 2)
        : 0;
    const flowChainRank =
      typeof input.flowChainRank === 'number' && Number.isFinite(input.flowChainRank)
        ? Math.max(0, Math.floor(input.flowChainRank))
        : 0;

    // --- 1. Advance active timers ---
    if (this.heroTimer > 0) {
      this.heroTimer = Math.max(0, this.heroTimer - dt);
    }
    if (this.insightTimer > 0) {
      this.insightTimer = Math.max(0, this.insightTimer - dt);
      if (this.insightTimer <= 0) {
        this.snapshot.insight.visible = false;
        this.snapshot.insight.progress = 0;
      } else {
        this.snapshot.insight.progress = clamp(
          this.insightTimer / Math.max(0.5, this.insightDuration),
          0,
          1
        );
      }
    }
    if (this.insightCooldown > 0) {
      this.insightCooldown = Math.max(0, this.insightCooldown - dt);
    }

    // --- 2. Evaluate Tier 1 Dominant Directive Triggers (Strict Priority, Non-Swallowing) ---
    // Reserve the full wake window, including frames when a hard hazard
    // temporarily docks it. Gate and completion edges remain unconsumed.
    let directiveTriggered = this.heroTimer > 0 &&
      this.snapshot.directive.category === 'EMERGENCY RECOVERY';

    // 2A. Emergency G-LOC Wake-Up Recovery Directive (Highest Directive Priority!)
    if (
      (input.recentGlocWakeUp || (alocRec > 0.35 && input.isStalled)) &&
      !input.glocActive &&
      simTime - this.lastGlocDirectiveTime >= 10.0
    ) {
      this.lastGlocDirectiveTime = simTime;
      directiveTriggered = true;
      this.triggerDirective(
        'EMERGENCY RECOVERY',
        'crimson',
        'CONSCIOUSNESS RESTORED — RECOVER CRAFT!',
        'Steady the pitch and level the wings.',
        '[A/D] LEVEL WINGS • [SHIFT] POWER',
        this.stickyDockLabel || 'STABILIZE CRAFT',
        4.4
      );
    }

    // 2B. Calibration Gate Transitions & Completion (does NOT swallow Gravity Maneuvers when no gate transitioned!)
    if (!directiveTriggered && input.encounterId === 'calibration') {
      if (input.calibrationComplete && !this.announcedCalibrationComplete) {
        this.announcedCalibrationComplete = true;
        directiveTriggered = true;
        this.stickyDockLabel = 'CALIBRATION COMPLETE — [ESC] FOR MISSIONS';
        this.stickyDockTone = 'gold';
        this.stickyDockCategory = 'SORTIE COMPLETE';
        this.triggerDirective(
          'SORTIE COMPLETE',
          'gold',
          'FLIGHT CALIBRATION CERTIFIED!',
          'All 5 aerodynamic & orbital gates cleared. Open [ESC] Hangar to launch Orion-79 Roche Slingshot or combat sorties!',
          '[ESC] OPEN HANGAR • OR CONTINUE FREE FLIGHT',
          this.stickyDockLabel,
          5.5
        );
      } else if (
        calGateIdx >= 0 &&
        calGateIdx !== this.lastCalibrationGateIdx &&
        this.encounterElapsed > 0.4
      ) {
        this.lastCalibrationGateIdx = calGateIdx;
        directiveTriggered = true;
        const brief = CALIBRATION_GATE_BRIEFS[input.calibrationGateKind];
        const gateNum = calGateIdx + 1;
        if (brief) {
          this.stickyDockLabel = brief.dockLabel;
          this.stickyDockTone = 'cyan';
          this.stickyDockCategory = 'FLIGHT DIRECTIVE';
          this.triggerDirective(
            'FLIGHT DIRECTIVE',
            'cyan',
            brief.headline,
            brief.body,
            brief.keyHint,
            brief.dockLabel,
            4.6
          );
        } else {
          const cleanLabel =
            (input.calibrationGateLabel || '').replace(/^GATE\s*\d+\s*\/\/\s*/i, '').trim() ||
            'NEXT GATE';
          const dock = `GATE ${gateNum}/${calGateTotal}: ${cleanLabel}`;
          this.stickyDockLabel = dock;
          this.stickyDockTone = 'cyan';
          this.stickyDockCategory = 'FLIGHT DIRECTIVE';
          this.triggerDirective(
            'FLIGHT DIRECTIVE',
            'cyan',
            `GATE 0${gateNum} // ${cleanLabel}`,
            'Align your Flight-Path Marker cleanly through the next golden calibration gate.',
            '[SHIFT/X] POWER • [N/CTRL/RMB] BOOST',
            dock,
            4.2
          );
        }
      }
    }

    // 2C. Combat Sortie Complete (all rivals decohered)
    if (
      !directiveTriggered &&
      initialRivals > 0 &&
      aliveRivals === 0 &&
      !this.announcedMissionClear &&
      this.encounterElapsed > 1.5
    ) {
      this.announcedMissionClear = true;
      directiveTriggered = true;
      this.stickyDockLabel = 'AIRSPACE CLEAR — [ESC] HANGAR';
      this.stickyDockTone = 'gold';
      this.stickyDockCategory = 'SORTIE COMPLETE';
      this.triggerDirective(
        'SORTIE COMPLETE',
        'gold',
        'AIRSPACE SECURED // RIVALS DECOHERED',
        'All rival craft neutralized. Free-fly this world’s atmosphere & gravity wells, or open [ESC] Hangar for upgrades!',
        '[ESC] HANGAR & UPGRADES • [V] PURE FLOW',
        this.stickyDockLabel,
        5.4
      );
    }

    // 2D. Spatial Gravity Maneuver Directives (available on ALL worlds including calibration around Vesper-79!)
    if (!directiveTriggered && this.heroTimer <= 0.2 && this.encounterElapsed > 4.5) {
      if (
        slingChain >= 2 &&
        (slingChain > this.prevSlingshotChain || input.recentSlingshot) &&
        simTime - this.lastZoneChainTime >= 14.0
      ) {
        this.lastZoneChainTime = simTime;
        const bodyUpper = (input.dominantBodyName || 'BINARY MOON').toUpperCase();
        this.triggerDirective(
          'GRAVITY MANEUVER',
          'gold',
          `BINARY SLINGSHOT CHAIN ×${slingChain} // ${bodyUpper}`,
          'Boost capacitor surged to 100% & overheat cleared! Arc straight toward the twin moon to extend your chain.',
          '[N/CTRL/RMB] BOOST • CHAIN +HONOR',
          this.stickyDockLabel,
          4.0
        );
      } else if (tidalSaddle > 0.42 && simTime - this.lastZoneSaddleTime >= 22.0) {
        this.lastZoneSaddleTime = simTime;
        this.triggerDirective(
          'GRAVITY MANEUVER',
          'violet',
          `TIDAL ZERO-G SADDLE (${localG.toFixed(2)}G)`,
          'Planetary weight cancelled! Execute zero-stall flips & passively harvest Boost capacitor charge.',
          'MICRO-G ACROBATICS • PASSIVE BOOST HARVEST',
          this.stickyDockLabel,
          4.0
        );
      } else if (oberthWin > 0.35 && simTime - this.lastZoneOberthTime >= 22.0) {
        this.lastZoneOberthTime = simTime;
        const bodyUpper = (input.dominantBodyName || 'MOON WELL').toUpperCase();
        const multTag = oberthMult > 1.1 ? ` (${oberthMult.toFixed(1)}× ACTIVE)` : '';
        this.triggerDirective(
          'GRAVITY MANEUVER',
          'gold',
          `OBERTH PERIAPSIS WINDOW // ${bodyUpper}${multTag}`,
          'Skim tangent past the moon’s golden shell & ignite BOOST now for multiplied orbital exit ΔV!',
          '[N/CTRL/RMB] BOOST • OBERTH PERIAPSIS',
          this.stickyDockLabel,
          4.0
        );
      }
    }
    this.prevSlingshotChain = slingChain;

    // --- 3. Finalize Tier 1 Directive View (with Tier 0 Hazard Arbitration) ---
    // EMERGENCY RECOVERY yields to re-entering G-LOC, GPWS terrain, or fresh Ultra-G; stays dominant over stall/icing.
    const dir = this.snapshot.directive;
    const isEmergencyRecovery = this.heroTimer > 0 && dir.category === 'EMERGENCY RECOVERY';
    if (isEmergencyRecovery) {
      const motorSteadiness =
        typeof input.motorSteadiness === 'number' && Number.isFinite(input.motorSteadiness)
          ? clamp(input.motorSteadiness, 0, 1)
          : 1;
      dir.body = input.isStalled
        ? stallAction(input.alpha ?? 0, this.inverted) + ' • STALL'
        : motorSteadiness < 0.72
          ? this.bodyTemplate + ' • HANDS TREMBLING'
          : this.bodyTemplate;
    }
    const hardHazardOverride = input.glocActive || input.terrainHazard || input.overGHazard;
    const hazardActive = Boolean(input.activeHazard) || input.glocActive;
    const suppressDirective = isEmergencyRecovery ? hardHazardOverride : hazardActive;
    dir.suppressedByHazard = suppressDirective;
    if (this.heroTimer > 0) {
      dir.stage = suppressDirective ? 'docked' : 'hero';
      dir.visible = !input.glocActive && (!suppressDirective || Boolean(this.stickyDockLabel));
      dir.progress = clamp(this.heroTimer / Math.max(0.5, this.heroDuration), 0, 1);
    } else if (this.stickyDockLabel) {
      dir.stage = 'docked';
      dir.visible = !input.glocActive;
      dir.dockLabel = this.stickyDockLabel;
      dir.tone = this.stickyDockTone;
      dir.category = this.stickyDockCategory;
      dir.progress = 0;
    } else {
      dir.stage = 'idle';
      dir.visible = false;
      dir.progress = 0;
    }

    // --- 4. Evaluate Tier 2 Contextual Pilot-Skill & World-Physics Insights ---
    const canShowInsight =
      !hazardActive &&
      dir.stage !== 'hero' &&
      this.insightTimer <= 0 &&
      this.insightCooldown <= 0;

    if (canShowInsight) {
      let pickId = '';
      if ((greyout > 0.25 || perfusion < 0.55) && !this.shownInsights.has('ultra_g_greyout')) {
        pickId = 'ultra_g_greyout';
      } else if (
        Number.isFinite(input.gLoad) &&
        gLoad >= 6.8 &&
        !input.agsmActive &&
        !this.shownInsights.has('agsm_brace_tech')
      ) {
        pickId = 'agsm_brace_tech';
      } else if (input.boostOverheated && !this.shownInsights.has('boost_overheat')) {
        pickId = 'boost_overheat';
      } else if (icing > 0.2 && !input.antiIceEnabled && !this.shownInsights.has('pitot_anti_ice')) {
        pickId = 'pitot_anti_ice';
      } else if (leeRotor > 0.26 && !this.shownInsights.has('leeward_rotor_escape')) {
        pickId = 'leeward_rotor_escape';
      } else if (
        input.entryCorridor === 'STEEP' &&
        reentryHeat > 0.14 &&
        !this.shownInsights.has('steep_entry_corridor')
      ) {
        pickId = 'steep_entry_corridor';
      } else if (reentryHeat >= 0.32 && !this.shownInsights.has('reentry_heat_manage')) {
        pickId = 'reentry_heat_manage';
      } else if (tidalSaddle > 0.3 && !this.shownInsights.has('tidal_saddle_physics')) {
        pickId = 'tidal_saddle_physics';
      } else if (oberthWin > 0.25 && !this.shownInsights.has('oberth_boost_physics')) {
        pickId = 'oberth_boost_physics';
      } else if (
        Boolean(input.isExpedition) &&
        karmanFrac >= 0.7 &&
        karmanFrac < 1.05 &&
        !this.shownInsights.has('karman_breakout_climb')
      ) {
        pickId = 'karman_breakout_climb';
      } else if ((whipWin > 0.14 || input.recentWhipCarve) && !this.shownInsights.has('apex_whip_carve')) {
        pickId = 'apex_whip_carve';
      } else if (gLoad >= 3.5 && gLoad <= 7.2 && !this.shownInsights.has('high_g_adrenaline')) {
        pickId = 'high_g_adrenaline';
      } else if (soarPulse > 0.32 && !this.shownInsights.has('dynamic_soar_shear')) {
        pickId = 'dynamic_soar_shear';
      } else if (flowChainRank >= 2 && !this.shownInsights.has('kinetic_flow_chain')) {
        pickId = 'kinetic_flow_chain';
      } else if (groundEff > 0.24 && agl >= 10 && !this.shownInsights.has('ground_effect_harvest')) {
        pickId = 'ground_effect_harvest';
      } else if (
        (input.recentThrottleDetent || (this.encounterElapsed > 16.0 && throttleLever > 0.1)) &&
        !this.shownInsights.has('persistent_throttle')
      ) {
        pickId = 'persistent_throttle';
      }

      if (pickId) {
        this.activateInsight(INSIGHT_CATALOG[pickId]);
      }
    }

    // Hide active insight cleanly during Critical Hazard or HERO Directive so focal center never clashes
    if (this.insightTimer > 0) {
      this.snapshot.insight.visible = !hazardActive && dir.stage !== 'hero';
    }

    return this.snapshot;
  }

  private triggerDirective(
    category: DirectiveCategory,
    tone: DirectiveTone,
    headline: string,
    body: string,
    keyHint: string,
    dockLabel: string,
    durationSec: number
  ): void {
    const dir = this.snapshot.directive;
    dir.category = category;
    dir.tone = tone;
    dir.headline = headline;
    this.bodyTemplate = body;
    this.hintTemplate = keyHint;
    dir.body = pitchText(body, this.inverted);
    dir.keyHint = pitchText(keyHint, this.inverted);
    dir.dockLabel = dockLabel;
    dir.stage = 'hero';
    dir.visible = true;
    dir.progress = 1;
    this.heroDuration = Math.max(2.0, durationSec);
    this.heroTimer = this.heroDuration;
  }

  private activateInsight(def: InsightDef): void {
    this.shownInsights.add(def.id);
    this.insightDuration = def.durationSec;
    this.insightTimer = def.durationSec;
    this.insightCooldown = def.durationSec + 11.5;
    const ins = this.snapshot.insight;
    ins.visible = true;
    ins.id = def.id;
    ins.tone = def.tone;
    ins.category = def.category;
    ins.headline = def.headline;
    ins.body = pitchText(def.body, this.inverted);
    ins.keyHint = pitchText(def.keyHint, this.inverted);
    ins.progress = 1;
  }
}
