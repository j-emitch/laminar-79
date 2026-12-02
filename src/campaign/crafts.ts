import type { CraftTierId, CraftUpgrades } from '../sim/types';

export interface CraftCatalogEntry {
  id: CraftTierId;
  codeName: string;
  title: string;
  tierNumber: 1 | 2 | 3;
  tagline: string;
  aeroSummary: string;
  cockpitSummary: string;
  signatureVerbName: string;
  costCredits: number;
  requiredXp: number;
  accentColor: string;
}

export interface UpgradeCatalogEntry {
  id: keyof CraftUpgrades;
  name: string;
  costCredits: number;
  tierHint: string;
  description: string;
}

export const CRAFT_CATALOG: CraftCatalogEntry[] = [
  {
    id: 'sol_drifter',
    codeName: 'MK-I',
    title: 'Sol-Drifter',
    tierNumber: 1,
    tagline: 'RIDE THE FLOW // Salvaged Avrocar-Lineage Skiff',
    aeroSummary:
      '8-strip Blade-Element wing & tail solver with Goman-Khrabrov dynamic stall hysteresis and strippable yoke governor.',
    cockpitSummary:
      'Brushed-chrome center yoke, sliding left throttle quadrant, mechanical air-brake lever, 70s CRT Cl-α Lissajous scope.',
    signatureVerbName: 'SPACE: Air-Brake & Maneuver Flap Snap',
    costCredits: 0,
    requiredXp: 0,
    accentColor: '#00f5ff',
  },
  {
    id: 'velvet_saucer',
    codeName: 'TYPE-77',
    title: 'Velvet Saucer',
    tierNumber: 2,
    tagline: 'REDIRECT THE FLOW // Coandă-Rim Lenticular UFO',
    aeroSummary:
      '8-sector Avrocar Coandă rim jets with detachment hysteresis, holonomic Q/E lateral slide, rotor gyro-precession & Polhamus vortex lift.',
    cockpitSummary:
      'Mirrored disco-faceted canopy, twin articulated gimbal levers, radial vector rings & 8 live sector-attachment EQ bars.',
    signatureVerbName: 'SPACE: Coandă Rim Overblow Burst',
    costCredits: 850,
    requiredXp: 350,
    accentColor: '#ff3ea5',
  },
  {
    id: 'stardust',
    codeName: 'VORTEX-9',
    title: 'Stardust',
    tierNumber: 3,
    tagline: 'AUTHOR THE FLOW // MHD Plasma-Sheath Harmonic Craft',
    aeroSummary:
      'Active plasma-sheath separation control, 75% Lorentz induced-drag suppression, and sculpted neon vortex ring shedding.',
    cockpitSummary:
      'Obsidian-chrome prism cockpit with levitating magnetic twin gyro-orbs & neon holo-faders tracked by gloved IK hands.',
    signatureVerbName: 'SPACE: Vortex Ring Sculptor',
    costCredits: 1800,
    requiredXp: 900,
    accentColor: '#ffd166',
  },
];

export const UPGRADE_CATALOG: UpgradeCatalogEntry[] = [
  {
    id: 'governorStripped',
    name: 'Strip SAS Yoke Governor',
    costCredits: 300,
    tierHint: 'MK-I Sol-Drifter',
    description:
      'Launches Sol-Drifter with the 1979 hydromechanical SAS damper disengaged by default for raw Goman-Khrabrov flick-and-release authority (H still toggles SAS in flight).',
  },
  {
    id: 'harmonicCapacitor',
    name: 'Studio-79 Phase Capacitor',
    costCredits: 420,
    tierHint: 'All Craft',
    description:
      'Cuts Harmonic Disc cooldown by 30% and amplifies beat-synced Gold Overdrive disc spin & torque shock.',
  },
  {
    id: 'counterRotatingRotor',
    name: 'Counter-Rotating Turborotor',
    costCredits: 520,
    tierHint: 'Type-77 Velvet Saucer',
    description:
      'Cancels authentic Avrocar gyroscopic pitch-to-roll precession for razor-pure holonomic saucer strafing.',
  },
  {
    id: 'vortexSculptor',
    name: 'Harmonic Vortex Sculptor',
    costCredits: 640,
    tierHint: 'All Craft / Stardust',
    description:
      'Boosts trailing Lamb-Oseen wake circulation by +32% and accelerates Stardust neon vortex ring sculpting.',
  },
];
