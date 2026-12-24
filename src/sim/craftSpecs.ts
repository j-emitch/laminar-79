import type { Vec3 } from './math';
import type { CraftTierId } from './types';

/** Exhaustiveness helper for switches and lookups over closed unions such as CraftTierId and FlightWorld. */
export function assertNever(x: never, label = 'unexpected value'): never {
  throw new Error(`Unhandled ${label}: ${String(x)}`);
}

/** Ordered list of playable craft tiers matching CRAFT_CATALOG order. */
export const CRAFT_TIER_IDS: readonly CraftTierId[] = [
  'sol_drifter',
  'velvet_saucer',
  'stardust',
  'chronos_dart',
] as const;

export interface CraftPhysicalSpec {
  readonly mass: number; // kg
  readonly inertia: Readonly<Vec3>; // Principal moments (Ix, Iy, Iz) kg*m^2
  readonly wingspan: number; // m
  readonly wingArea: number; // m^2
  readonly maxThrust: number; // N (nominal full-throttle thrust / jet momentum flux)
  readonly qRef: number; // Pa (reference dynamic pressure for yoke/stick stiffening)
  readonly minDiveSink: number; // m/s (minimum vertical sink rate to breach water surface)
  readonly hudTag: string; // Compact HUD craft/mode badge tag
  readonly verbLabel: string; // Full cockpit radio label for Space signature verb
  readonly verbShortLabel: string; // Compact cockpit hover label for Space signature verb
  readonly accentColorHex: number; // Primary emissive / livery hex color
  readonly accentColorCss: string; // Primary CSS hex color string
  readonly secondaryColorHex: number; // Secondary accent hex color
  readonly rimPalette: readonly [number, number, number]; // 3 alternating rim-light hex colors
  readonly audioResonance: number; // Synth harmonic resonance multiplier
  readonly canopyTierStyle: number; // Shader uniform uTierStyle for canopyGlass.ts
  readonly visorTierStyle: number; // Shader uniform uTierStyle for helmetVisor.ts
  readonly canopyTintHex: number; // Internal acrylic canopy tint hex color
  readonly shellColorHex: number; // Cockpit bow / primary shell alloy hex color
  readonly accentTrimHex: number; // Cockpit satin chrome / trim hex color
  readonly tailDownwashInit: number; // Initial horizontal tail downwash angle (rad)
  readonly wingTipY: number; // Local-frame wingtip condensation emitter Y (m)
  readonly wingTipZ: number; // Local-frame wingtip condensation emitter Z (m)
  readonly wingFlexGain: number; // Visual aeroelastic wingtip flex multiplier
  readonly descentVy: number; // Default water-entry lesson approach vertical speed (m/s)
  readonly descentVz: number; // Default water-entry lesson approach forward speed (m/s)
  readonly ridgeStartX: number; // Default ridge lesson start X offset (m)
  readonly ridgeStartY: number; // Default ridge lesson start altitude (m)
  readonly ridgeCruiseVz: number; // Default ridge lesson approach forward speed (m/s)
}

/**
 * Single source of truth for per-tier physical, HUD, visual, and audio constants.
 * Always clone `inertia` when assigning onto a mutable AircraftState.
 */
export const CRAFT_SPECS: Record<CraftTierId, CraftPhysicalSpec> = {
  sol_drifter: {
    mass: 1120,
    inertia: { x: 2350, y: 3600, z: 2100 },
    wingspan: 10.2,
    wingArea: 16.0,
    maxThrust: 9200,
    qRef: 6800,
    minDiveSink: 2,
    hudTag: 'SAS',
    verbLabel: 'HIGH-LIFT SPLIT FLAPS / AIRBRAKE',
    verbShortLabel: 'FLAP / AIRBRAKE LEVER',
    accentColorHex: 0x00f5ff,
    accentColorCss: '#00f5ff',
    secondaryColorHex: 0xffd166,
    rimPalette: [0x00f5ff, 0xffd166, 0x00f5ff],
    audioResonance: 1.0,
    canopyTierStyle: 0.0,
    visorTierStyle: 0.0,
    canopyTintHex: 0x28627a,
    shellColorHex: 0x222634,
    accentTrimHex: 0x9ea8b8,
    tailDownwashInit: 0.032,
    wingTipY: -0.16,
    wingTipZ: -2.35,
    wingFlexGain: 1.0,
    descentVy: -4,
    descentVz: -62,
    ridgeStartX: 72,
    ridgeStartY: 208,
    ridgeCruiseVz: -82,
  },
  velvet_saucer: {
    mass: 1080,
    inertia: { x: 2400, y: 3800, z: 2400 },
    wingspan: 9.2,
    wingArea: 22.5,
    maxThrust: 17200,
    qRef: 8200,
    minDiveSink: 1.5,
    hudTag: 'CND',
    verbLabel: 'COANDĂ RIM OVERBLOW',
    verbShortLabel: 'COANDĂ OVERBLOW',
    accentColorHex: 0xff3ea5,
    accentColorCss: '#ff3ea5',
    secondaryColorHex: 0xffd166,
    rimPalette: [0xff3ea5, 0xffd166, 0x00f5ff],
    audioResonance: 0.74,
    canopyTierStyle: 1.0,
    visorTierStyle: 1.0,
    canopyTintHex: 0x523688,
    shellColorHex: 0x35264e,
    accentTrimHex: 0xa292d4,
    tailDownwashInit: 0,
    wingTipY: -0.16,
    wingTipZ: -2.25,
    wingFlexGain: 0.35,
    descentVy: -4,
    descentVz: -62,
    ridgeStartX: 72,
    ridgeStartY: 208,
    ridgeCruiseVz: -62,
  },
  stardust: {
    mass: 920,
    inertia: { x: 1850, y: 2900, z: 1750 },
    wingspan: 9.6,
    wingArea: 19.0,
    maxThrust: 11800,
    qRef: 11000,
    minDiveSink: 3,
    hudTag: 'MHD',
    verbLabel: 'MHD VORTEX SCULPT',
    verbShortLabel: 'MHD VORTEX PILLAR',
    accentColorHex: 0xffd166,
    accentColorCss: '#ffd166',
    secondaryColorHex: 0x00f5ff,
    rimPalette: [0xffd166, 0x00f5ff, 0xffd166],
    audioResonance: 1.32,
    canopyTierStyle: 2.0,
    visorTierStyle: 2.0,
    canopyTintHex: 0x6e5a34,
    shellColorHex: 0x151224,
    accentTrimHex: 0xc6a252,
    tailDownwashInit: 0,
    wingTipY: -0.12,
    wingTipZ: -2.35,
    wingFlexGain: 1.0,
    descentVy: -7.5,
    descentVz: -72,
    ridgeStartX: 95,
    ridgeStartY: 211,
    ridgeCruiseVz: -62,
  },
  chronos_dart: {
    mass: 890,
    inertia: { x: 1780, y: 2800, z: 1680 },
    wingspan: 10.2,
    wingArea: 16.4,
    maxThrust: 12800,
    qRef: 12800,
    minDiveSink: 2.2,
    hudTag: 'WVR',
    verbLabel: 'SHOCK-WAVE COMPRESSION & HYDROFOIL TRIM',
    verbShortLabel: 'SHOCK-WAVE COMPRESSION',
    accentColorHex: 0x38f8b0,
    accentColorCss: '#38f8b0',
    secondaryColorHex: 0x00f5ff,
    rimPalette: [0x38f8b0, 0x00f5ff, 0xffd166],
    audioResonance: 1.56,
    canopyTierStyle: 3.0,
    visorTierStyle: 3.0,
    canopyTintHex: 0x1e6e58,
    shellColorHex: 0x0f1c1a,
    accentTrimHex: 0x38f8b0,
    tailDownwashInit: 0,
    wingTipY: -0.14,
    wingTipZ: -2.65,
    wingFlexGain: 0.85,
    descentVy: -6.5,
    descentVz: -78,
    ridgeStartX: 88,
    ridgeStartY: 212,
    ridgeCruiseVz: -88,
  },
};
