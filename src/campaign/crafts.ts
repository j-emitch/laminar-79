import type { CraftTierId, CraftUpgrades } from '../sim/types';

export interface CraftCatalogEntry {
  id: CraftTierId;
  codeName: string;
  title: string;
  tierNumber: 1 | 2 | 3 | 4;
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
      'Hold nose down into deep water, then release to glide. Tap Space for flap lift and braking. Pull up in the plume.',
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
      'Enter at a shallow angle under power. Slide across the current with Q/E and hold Space to redirect the rim jets upward.',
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
      'Release a steep dive early. Boost (N / CTRL / RMB) spends charge on a low-drag sheath. Pitch up in short pulses to breach.',
    cockpitSummary:
      'Obsidian-chrome prism cockpit with levitating magnetic twin gyro-orbs & neon holo-faders tracked by gloved IK hands.',
    signatureVerbName: 'SPACE: Vortex Ring Sculptor',
    costCredits: 1800,
    requiredXp: 900,
    accentColor: '#ffd166',
  },
  {
    id: 'chronos_dart',
    codeName: 'CHRONOS-X',
    title: 'Chronos Dart',
    tierNumber: 4,
    tagline: 'RIDE THE SHOCK // Forward-Swept Hypersonic Waverider',
    aeroSummary:
      'Forward-swept wings delay tip stall deep into extreme alpha. Hold Space to compress shock lift in air or lock hydrofoil trim across water.',
    cockpitSummary:
      'Emerald-tinted titanium prism canopy, forward-swept strake sightlines, shock-compression Mach dial & active boundary-layer suction gauge.',
    signatureVerbName: 'SPACE: Shock-Wave Compression & Hydrofoil Trim',
    costCredits: 2600,
    requiredXp: 1400,
    accentColor: '#38f8b0',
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
  {
    id: 'laminarBoundaryPump',
    name: 'Boundary-Layer Suction Pump',
    costCredits: 760,
    tierHint: 'All Craft / Chronos-X',
    description:
      'Actively bleeds low-momentum wing boundary air to delay AoA flow separation by +1.8 deg and reduce parasitic drag by 10%.',
  },
];
