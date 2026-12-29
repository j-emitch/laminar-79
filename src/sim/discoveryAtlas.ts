import { FLIGHT_WORLDS, type FlightWorld } from './flightMastery';
import { clamp, type Vec3 } from './math';

export type AtlasTier = 1 | 2 | 3;

export type WorldTellKind =
  | 'sun_glint'
  | 'vapor_plume'
  | 'aurora_pillar'
  | 'wildlife_line'
  | 'magma_glow'
  | 'coral_beacon';

export type SecretClaimMode =
  | 'on_foot'
  | 'parkour'
  | 'submerged'
  | 'low_pass'
  | 'hoverboard';

export type SecretBand = 'inner_mid' | 'outer_frontier';

export type ScannerBearingCone = 'AHEAD' | 'LEFT' | 'RIGHT' | 'BEHIND' | 'NONE';

export const SECRET_SITE_IDS = Object.freeze([
  'aurelia_glacier_chime',
  'aurelia_wind_bell_saddle',
  'pelagia_sunken_astrolabe',
  'pelagia_western_seamount_shrine',
  'orion_perigee_prism',
  'orion_lagrange_monolith',
  'sahara_singing_cistern',
  'sahara_helios_obelisk',
  'calypso_cenote_harp',
  'calypso_tepui_sanctum',
  'vulcan_basalt_organ',
  'vulcan_pyre_archive',
  'borealis_frost_orrery',
  'borealis_midnight_lighthouse',
  'gaia_meridian_cairn',
  'gaia_pelagic_vault',
] as const);

export type SecretSiteId = (typeof SECRET_SITE_IDS)[number];

export interface AtlasEntryBase {
  readonly id: string;
  readonly worldId: FlightWorld;
  readonly tier: AtlasTier;
  readonly name: string;
  readonly regionLabel: string;
  readonly pos: Readonly<Vec3>;
  readonly hiddenUntilDiscovered: boolean;
  readonly requiresCrownPad: boolean;
}

export interface Tier1LandmarkEntry extends AtlasEntryBase {
  readonly tier: 1;
  readonly hiddenUntilDiscovered: false;
  readonly landmarkTag: string;
}

export interface Tier2PoiEntry extends AtlasEntryBase {
  readonly tier: 2;
  readonly hiddenUntilDiscovered: false;
  readonly poiKind: string;
}

export interface SecretSiteDef extends AtlasEntryBase {
  readonly id: SecretSiteId;
  readonly tier: 3;
  readonly hiddenUntilDiscovered: true;
  readonly band: SecretBand;
  /** Cryptic geographic hint without coordinates, numeric distances, or headings. */
  readonly clue: string;
  /** Non-spoiler short title shown in the Atlas prior to discovery. */
  readonly hintTitle: string;
  readonly tellKind: WorldTellKind;
  /** Passive Harmonic Resonance Scanner carrier frequency (Hz). */
  readonly scannerFreqHz: number;
  /** Passive Harmonic Resonance Scanner detection radius (400..1500 m). */
  readonly scannerRadiusM: number;
  readonly claimMode: SecretClaimMode;
  /** Physical claim radius (< 100 m). */
  readonly claimRadiusM: number;
}

export type AtlasEntry = Tier1LandmarkEntry | Tier2PoiEntry | SecretSiteDef;

export interface RedactedSecretAtlasCard {
  readonly id: SecretSiteId;
  readonly worldId: FlightWorld;
  readonly tier: 3;
  readonly discovered: false;
  readonly hintTitle: string;
  readonly regionLabel: string;
  readonly band: SecretBand;
  readonly clue: string;
  readonly tellKind: WorldTellKind;
  readonly claimMode: SecretClaimMode;
}

export interface DiscoveredSecretAtlasCard extends Omit<RedactedSecretAtlasCard, 'discovered'> {
  readonly discovered: true;
  readonly name: string;
  readonly pos: Readonly<Vec3>;
}

export type SecretAtlasCard = RedactedSecretAtlasCard | DiscoveredSecretAtlasCard;

/**
 * Output of the passive Harmonic Resonance Scanner.
 * Intentionally excludes exact distance, coordinates, secret ID, and secret name.
 */
export interface HarmonicScannerOutput {
  active: boolean;
  signalStrength: number;
  bearingCone: ScannerBearingCone;
  pulseRateHz: number;
  resonanceFreqHz: number;
  tellKind: WorldTellKind | null;
}

export interface SecretClaimContext {
  worldId: FlightWorld;
  pos: Readonly<Vec3>;
  activeMode: SecretClaimMode;
  aglM?: number;
  waterDepthM?: number;
  discoveredSet?: ReadonlySet<string>;
}

export interface SecretClaimResult {
  claimed: boolean;
  secretId: SecretSiteId | null;
  entry: SecretSiteDef | null;
  wrongModeHint: SecretClaimMode | null;
}

function freezePos(x: number, y: number, z: number): Readonly<Vec3> {
  return Object.freeze({ x, y, z });
}

function t1(
  id: string,
  worldId: FlightWorld,
  name: string,
  regionLabel: string,
  landmarkTag: string,
  x: number,
  y: number,
  z: number
): Tier1LandmarkEntry {
  return Object.freeze({
    id,
    worldId,
    tier: 1 as const,
    name,
    regionLabel,
    landmarkTag,
    pos: freezePos(x, y, z),
    hiddenUntilDiscovered: false as const,
    requiresCrownPad: false,
  });
}

function t2(
  id: string,
  worldId: FlightWorld,
  name: string,
  regionLabel: string,
  poiKind: string,
  x: number,
  y: number,
  z: number
): Tier2PoiEntry {
  return Object.freeze({
    id,
    worldId,
    tier: 2 as const,
    name,
    regionLabel,
    poiKind,
    pos: freezePos(x, y, z),
    hiddenUntilDiscovered: false as const,
    requiresCrownPad: false,
  });
}

function t3(def: {
  id: SecretSiteId;
  worldId: FlightWorld;
  name: string;
  hintTitle: string;
  regionLabel: string;
  band: SecretBand;
  x: number;
  y: number;
  z: number;
  requiresCrownPad: boolean;
  clue: string;
  tellKind: WorldTellKind;
  scannerFreqHz: number;
  scannerRadiusM: number;
  claimMode: SecretClaimMode;
  claimRadiusM: number;
}): SecretSiteDef {
  return Object.freeze({
    id: def.id,
    worldId: def.worldId,
    tier: 3 as const,
    name: def.name,
    hintTitle: def.hintTitle,
    regionLabel: def.regionLabel,
    band: def.band,
    pos: freezePos(def.x, def.y, def.z),
    hiddenUntilDiscovered: true as const,
    requiresCrownPad: def.requiresCrownPad,
    clue: def.clue,
    tellKind: def.tellKind,
    scannerFreqHz: def.scannerFreqHz,
    scannerRadiusM: def.scannerRadiusM,
    claimMode: def.claimMode,
    claimRadiusM: def.claimRadiusM,
  });
}

/**
 * Tier-1 macro landmarks mirrored from terrain definitions for Atlas orientation.
 * Always visible in both the World Atlas and navigation lists.
 */
export const TIER1_LANDMARKS: readonly Tier1LandmarkEntry[] = Object.freeze([
  // Aurelia-79 (calibration)
  t1('aurelia_ice_arch_1', 'calibration', 'Aurelia Sky-Arch', 'Central Cirque', 'ARCH', -18, 18, -415),
  t1('aurelia_observatory_1', 'calibration', 'East Cirque Dome', 'East Rim', 'OBS', 325, 118, -385),
  t1('aurelia_ice_arch_2', 'calibration', 'Glacier Gate Arch', 'Upper Tarn', 'ARCH', 32, 18, -770),
  // Pelagia-54 (twin_mirrors)
  t1('pelagia_sea_arch_1', 'twin_mirrors', 'East Coral Arch', 'Outer Lagoon', 'ARCH', 185, 42, -195),
  t1('pelagia_sea_arch_2', 'twin_mirrors', 'Lagoon Mirror Arch', 'Mirror Channel', 'ARCH', -135, 42, -245),
  t1('pelagia_ocean_rig_1', 'twin_mirrors', 'Atoll Platform 54', 'Inner Atoll', 'RIG', 140, 42, -35),
  // Orion-79 (roche_slingshot)
  t1('orion_ice_arch_1', 'roche_slingshot', 'Roche Spire Arch', 'Crater Rift', 'ARCH', 18, 24, -510),
  t1('orion_solar_w', 'roche_slingshot', 'Castor Relay Array', 'West Flank', 'SOLAR', -445, 128, -180),
  t1('orion_observatory_e', 'roche_slingshot', 'Pollux Watch Dome', 'East Flank', 'OBS', 445, 132, -720),
  // Sahara-Prime (grand_harmonic)
  t1('sahara_desert_arch_1', 'grand_harmonic', 'East Erg Arch', 'Sunlit Erg', 'ARCH', 145, 48, -150),
  t1('sahara_desert_arch_2', 'grand_harmonic', 'Oasis Gateway', 'Artesian Cove', 'ARCH', -220, 44, -185),
  t1('sahara_solar_array_1', 'grand_harmonic', 'Playa Helios Tower', 'Salt Pan', 'SOLAR', 325, 22, -235),
  // Calypso-4 (velvet_shear)
  t1('calypso_karst_bridge_1', 'velvet_shear', 'Emerald Span', 'Venturi Portal', 'BRIDGE', 12, 24, -185),
  t1('calypso_karst_bridge_2', 'velvet_shear', 'Cenote Vault', 'Flooded Delta', 'BRIDGE', -18, 24, -515),
  t1('calypso_tepui_observatory', 'velvet_shear', 'Roraima Dome', 'West Tepui', 'OBS', -210, 142, -350),
  // Vulcan-79 (vulcan_caldera)
  t1('vulcan_caldera_vent', 'vulcan_caldera', 'Central Obsidian Vent', 'Caldera Island', 'VENT', 10, 56, -460),
  t1('vulcan_obsidian_arch_1', 'vulcan_caldera', 'Basalt Rift Arch', 'East Breach', 'ARCH', 365, 62, -20),
  t1('vulcan_observatory_rim', 'vulcan_caldera', 'Caldera Rim Station', 'West Rim', 'OBS', -465, 148, -640),
  // Borealis-9 (borealis_fjord)
  t1('borealis_ice_arch_1', 'borealis_fjord', 'Aurora Sky-Arch', 'Fjord Narrows', 'ARCH', 0, 20, -320),
  t1('borealis_observatory_1', 'borealis_fjord', 'Fjord Cliff Dome', 'West Shelf', 'OBS', -380, 118, -420),
  t1('borealis_ocean_rig_1', 'borealis_fjord', 'Ice-Sea Research Rig', 'North Bay', 'RIG', 0, 20, -820),
  // Gaia-79 (free_flight)
  t1('gaia_ice_arch_north', 'free_flight', 'Alpine Cirque Arch', 'North Divide', 'ARCH', 0, 26, -490),
  t1('gaia_karst_bridge_west', 'free_flight', 'Tepui Jungle Span', 'West Canopy', 'BRIDGE', -220, 26, -265),
  t1('gaia_desert_arch_east', 'free_flight', 'Red-Erg Arch', 'East Erg', 'ARCH', 268, 52, -295),
  t1('gaia_sea_arch_south', 'free_flight', 'Coral Atoll Arch', 'South Ocean', 'ARCH', 35, 26, 340),
]);

/**
 * Tier-2 walkable POIs suitable for ground exploration and short outings.
 */
export const TIER2_POIS: readonly Tier2PoiEntry[] = Object.freeze([
  // Aurelia-79
  t2('aurelia_tarn_shore', 'calibration', 'Alpine Tarn Landing', 'Lower Basin', 'shore_camp', -88, 20, -140),
  t2('aurelia_east_ridge_beacon', 'calibration', 'East Cirque Windsock', 'East Ridge', 'beacon', 240, 84, -290),
  // Pelagia-54
  t2('pelagia_atoll_dock', 'twin_mirrors', 'Atoll Timber Jetty', 'Lagoon Inner', 'dock', 42, 43, -95),
  t2('pelagia_reef_shelf', 'twin_mirrors', 'Mirror Reef Overlook', 'Coral Rim', 'overlook', -110, 44, 65),
  // Orion-79
  t2('orion_tarn_overlook', 'roche_slingshot', 'Sapphire Tarn Terrace', 'Crater Floor', 'overlook', 85, 28, -260),
  t2('orion_slate_shelf', 'roche_slingshot', 'Castor Tether Pad', 'West Wall', 'anchor_pad', -290, 96, -340),
  // Sahara-Prime
  t2('sahara_oasis_well', 'grand_harmonic', 'Artesian Spring Cove', 'West Oasis', 'spring', -120, 16, -420),
  t2('sahara_salt_flats', 'grand_harmonic', 'Mirror Playa Marker', 'Playa Basin', 'marker', 210, 16, -210),
  // Calypso-4
  t2('calypso_mist_alcove', 'velvet_shear', 'Cataract Mist Bench', 'Portal Wall', 'overlook', 96, 36, -120),
  t2('calypso_delta_landing', 'velvet_shear', 'Emerald Delta Quay', 'South Delta', 'dock', -55, 25, 190),
  // Vulcan-79
  t2('vulcan_thermal_shelter', 'vulcan_caldera', 'Obsidian Shelter Bay', 'South Rim', 'shelter', -145, 42, -90),
  t2('vulcan_cinder_jetty', 'vulcan_caldera', 'Crater Moat Landing', 'Inner Moat', 'dock', 165, 18, -380),
  // Borealis-9
  t2('borealis_fjord_quay', 'borealis_fjord', 'Twilight Fjord Quay', 'South Narrows', 'dock', -120, 21, -110),
  t2('borealis_ice_cove', 'borealis_fjord', 'Rime Fracture Cove', 'East Wall', 'cove', 180, 24, -520),
  // Gaia-79
  t2('gaia_divide_cairn', 'free_flight', 'Continental Divide Cairn', 'Central Pass', 'cairn', 15, 62, -165),
  t2('gaia_atoll_shore', 'free_flight', 'Coral Shallows Pier', 'South Shore', 'dock', 80, 27, 215),
]);

/**
 * Tier-3 canonical hidden secrets (16 total: 2 per world).
 * Every world contains 1 high-res inner/mid secret (550..1950 m) and
 * 1 outer frontier secret (2200..5400 m) marked `requiresCrownPad: true`.
 */
export const SECRET_SITES: readonly SecretSiteDef[] = Object.freeze([
  // 1. Aurelia-79 (calibration)
  t3({
    id: 'aurelia_glacier_chime',
    worldId: 'calibration',
    name: 'Glacier Tuning Chime',
    hintTitle: 'Chime in the Ice',
    regionLabel: 'Western Cirque',
    band: 'inner_mid',
    x: -740,
    y: 141,
    z: -1020,
    requiresCrownPad: false,
    clue: 'Beneath the twin granite tooth west of the upper cirque tarn, glacial ice holds a bronze chime where morning light strikes cold quartz.',
    tellKind: 'sun_glint',
    scannerFreqHz: 432,
    scannerRadiusM: 900,
    claimMode: 'parkour',
    claimRadiusM: 48,
  }),
  t3({
    id: 'aurelia_wind_bell_saddle',
    worldId: 'calibration',
    name: 'Wind-Bell Saddle',
    hintTitle: 'Pale Spire of the Divide',
    regionLabel: 'Northern Cordillera',
    band: 'outer_frontier',
    x: 680,
    y: 176,
    z: -2960,
    requiresCrownPad: true,
    clue: 'Far beyond the northern snow saddle, follow the crest of the great divide wall until a pale spire answers the polar wind.',
    tellKind: 'aurora_pillar',
    scannerFreqHz: 396,
    scannerRadiusM: 1250,
    claimMode: 'on_foot',
    claimRadiusM: 55,
  }),

  // 2. Pelagia-54 (twin_mirrors)
  t3({
    id: 'pelagia_sunken_astrolabe',
    worldId: 'twin_mirrors',
    name: 'Sunken Reef Astrolabe',
    hintTitle: 'Drowned Brass Arcs',
    regionLabel: 'Eastern Lagoon Shelf',
    band: 'inner_mid',
    x: 610,
    y: 31,
    z: -690,
    requiresCrownPad: false,
    clue: 'Off the eastern rim of the mirror lagoon, follow the bright reef shelf downward where turquoise light pulses over drowned brass arcs.',
    tellKind: 'coral_beacon',
    scannerFreqHz: 528,
    scannerRadiusM: 850,
    claimMode: 'submerged',
    claimRadiusM: 52,
  }),
  t3({
    id: 'pelagia_western_seamount_shrine',
    worldId: 'twin_mirrors',
    name: 'Western Seamount Shrine',
    hintTitle: 'Shrine of the Far Stacks',
    regionLabel: 'Western Abyssal Arc',
    band: 'outer_frontier',
    x: -3180,
    y: 44,
    z: -1120,
    requiresCrownPad: true,
    clue: 'Skim past the storm-broken stacks toward the setting sun, where seabirds bank over lonely volcanic stone rising from deep sapphire water.',
    tellKind: 'wildlife_line',
    scannerFreqHz: 417,
    scannerRadiusM: 1400,
    claimMode: 'hoverboard',
    claimRadiusM: 65,
  }),

  // 3. Orion-79 (roche_slingshot)
  t3({
    id: 'orion_perigee_prism',
    worldId: 'roche_slingshot',
    name: 'Perigee Quartz Prism',
    hintTitle: 'Split Needle of Twilight',
    regionLabel: 'Eastern Slate Flank',
    band: 'inner_mid',
    x: 780,
    y: 176,
    z: -960,
    requiresCrownPad: false,
    clue: 'High on the eastern slate flank past the Pollux watch ridge, twilight catches a split quartz needle hanging quiet beneath twin moons.',
    tellKind: 'sun_glint',
    scannerFreqHz: 639,
    scannerRadiusM: 920,
    claimMode: 'parkour',
    claimRadiusM: 46,
  }),
  t3({
    id: 'orion_lagrange_monolith',
    worldId: 'roche_slingshot',
    name: 'Lagrange Basalt Monolith',
    hintTitle: 'Violet Pillar Beyond the Rift',
    regionLabel: 'Northwest Cordillera',
    band: 'outer_frontier',
    x: -2140,
    y: 108,
    z: -2680,
    requiresCrownPad: true,
    clue: 'Leave the twin spires behind toward the shadowed northwest wall, where violet shimmer rises from a carved basalt pillar above the rift.',
    tellKind: 'aurora_pillar',
    scannerFreqHz: 741,
    scannerRadiusM: 1350,
    claimMode: 'low_pass',
    claimRadiusM: 78,
  }),

  // 4. Sahara-Prime (grand_harmonic)
  t3({
    id: 'sahara_singing_cistern',
    worldId: 'grand_harmonic',
    name: 'Singing Sandstone Cistern',
    hintTitle: 'Mist in the Slipfaces',
    regionLabel: 'Northwest Erg',
    band: 'inner_mid',
    x: -690,
    y: 77,
    z: -940,
    requiresCrownPad: false,
    clue: 'Past the oasis spring where wind combs the northwest slipfaces, a cool wisp of mist climbs from a sunken sandstone drum.',
    tellKind: 'vapor_plume',
    scannerFreqHz: 369,
    scannerRadiusM: 780,
    claimMode: 'on_foot',
    claimRadiusM: 44,
  }),
  t3({
    id: 'sahara_helios_obelisk',
    worldId: 'grand_harmonic',
    name: 'Helios Mirror Obelisk',
    hintTitle: 'Flash at the Escarpment',
    regionLabel: 'Eastern Continental Erg',
    band: 'outer_frontier',
    x: 3420,
    y: 65,
    z: -1620,
    requiresCrownPad: true,
    clue: 'Ride east across the endless red-gold erg swells until a lone mirror-topped needle flashes sharp against the far continental escarpment.',
    tellKind: 'sun_glint',
    scannerFreqHz: 486,
    scannerRadiusM: 1450,
    claimMode: 'hoverboard',
    claimRadiusM: 62,
  }),

  // 5. Calypso-4 (velvet_shear)
  t3({
    id: 'calypso_cenote_harp',
    worldId: 'velvet_shear',
    name: 'Cenote Root Harp',
    hintTitle: 'Bench of Hanging Roots',
    regionLabel: 'Southern Karst Sink',
    band: 'inner_mid',
    x: -560,
    y: 197,
    z: 680,
    requiresCrownPad: false,
    clue: 'South of the narrow karst portal, follow spiraling canopy gliders toward a mossy sinkhole bench where cataract mist drapes hanging roots.',
    tellKind: 'wildlife_line',
    scannerFreqHz: 444,
    scannerRadiusM: 820,
    claimMode: 'parkour',
    claimRadiusM: 45,
  }),
  t3({
    id: 'calypso_tepui_sanctum',
    worldId: 'velvet_shear',
    name: 'Cloud-Ribbon Tepui Sanctum',
    hintTitle: 'Terrace of White Mist',
    regionLabel: 'Northeast Tablelands',
    band: 'outer_frontier',
    x: 2180,
    y: 68,
    z: -2420,
    requiresCrownPad: true,
    clue: 'Far across the northeastern tablelands beyond the braided delta, white cloud-ribbons pour endlessly from a hidden cliffside terrace.',
    tellKind: 'vapor_plume',
    scannerFreqHz: 512,
    scannerRadiusM: 1300,
    claimMode: 'low_pass',
    claimRadiusM: 74,
  }),

  // 6. Vulcan-79 (vulcan_caldera)
  t3({
    id: 'vulcan_basalt_organ',
    worldId: 'vulcan_caldera',
    name: 'Columnar Basalt Organ',
    hintTitle: 'Flutes That Breathe Amber',
    regionLabel: 'Northeast Rim',
    band: 'inner_mid',
    x: 840,
    y: 215,
    z: -720,
    requiresCrownPad: false,
    clue: 'Climb the warm northeastern rim past the fractured arch where amber cracks breathe softly through dark hexagonal basalt flutes.',
    tellKind: 'magma_glow',
    scannerFreqHz: 285,
    scannerRadiusM: 860,
    claimMode: 'on_foot',
    claimRadiusM: 46,
  }),
  t3({
    id: 'vulcan_pyre_archive',
    worldId: 'vulcan_caldera',
    name: 'Pyre Plinth Archive',
    hintTitle: 'Ring of Deep Embers',
    regionLabel: 'Southern Cinder Apron',
    band: 'outer_frontier',
    x: -1680,
    y: 57,
    z: 3260,
    requiresCrownPad: true,
    clue: 'Descend the southern cinder apron far past the lava bridge until deep ember fissures ring a quiet obsidian plinth.',
    tellKind: 'magma_glow',
    scannerFreqHz: 318,
    scannerRadiusM: 1480,
    claimMode: 'hoverboard',
    claimRadiusM: 64,
  }),

  // 7. Borealis-9 (borealis_fjord)
  t3({
    id: 'borealis_frost_orrery',
    worldId: 'borealis_fjord',
    name: 'Frost-Ringed Orrery',
    hintTitle: 'Curtain Light in the Cove',
    regionLabel: 'Eastern Ice Cliff',
    band: 'inner_mid',
    x: 720,
    y: 228,
    z: -610,
    requiresCrownPad: false,
    clue: 'Along the eastern ice cliff flanking the sky-arch bay, curtain light pools inside a fractured cove where rime coats ringed steel.',
    tellKind: 'aurora_pillar',
    scannerFreqHz: 852,
    scannerRadiusM: 900,
    claimMode: 'parkour',
    claimRadiusM: 48,
  }),
  t3({
    id: 'borealis_midnight_lighthouse',
    worldId: 'borealis_fjord',
    name: 'Midnight Steam Lighthouse',
    hintTitle: 'Warm Beacon in Sea-Fog',
    regionLabel: 'Western Coastal Range',
    band: 'outer_frontier',
    x: -2540,
    y: 110,
    z: -2120,
    requiresCrownPad: true,
    clue: 'Cross west above the coastal sea-fog far past the drift bay to a frost-locked beacon venting warm steam beneath northern ribbons.',
    tellKind: 'vapor_plume',
    scannerFreqHz: 963,
    scannerRadiusM: 1380,
    claimMode: 'on_foot',
    claimRadiusM: 56,
  }),

  // 8. Gaia-79 (free_flight)
  t3({
    id: 'gaia_meridian_cairn',
    worldId: 'free_flight',
    name: 'Meridian Crossing Cairn',
    hintTitle: 'Where Migrating Wings Turn',
    regionLabel: 'Northwest Divide Flank',
    band: 'inner_mid',
    x: -920,
    y: 190,
    z: -1160,
    requiresCrownPad: false,
    clue: 'Between alpine snowline and emerald tepui mist on the northwestern flank, migrating wings converge above a stacked basalt marker.',
    tellKind: 'wildlife_line',
    scannerFreqHz: 468,
    scannerRadiusM: 950,
    claimMode: 'on_foot',
    claimRadiusM: 50,
  }),
  t3({
    id: 'gaia_pelagic_vault',
    worldId: 'free_flight',
    name: 'Southern Pelagic Vault',
    hintTitle: 'Pulse Beneath the Swells',
    regionLabel: 'Southern Ocean Shelf',
    band: 'outer_frontier',
    x: 1940,
    y: 18,
    z: 3120,
    requiresCrownPad: true,
    clue: 'South past the red sand margin into open tropical shelf, pale turquoise flashes pulse beneath swells along the southern ocean break.',
    tellKind: 'coral_beacon',
    scannerFreqHz: 576,
    scannerRadiusM: 1420,
    claimMode: 'submerged',
    claimRadiusM: 58,
  }),
]);

export const ATLAS_ENTRIES: readonly AtlasEntry[] = Object.freeze([
  ...TIER1_LANDMARKS,
  ...TIER2_POIS,
  ...SECRET_SITES,
]);

const _secretById: Record<string, SecretSiteDef> = Object.create(null);
const _secretsByWorld: Record<FlightWorld, SecretSiteDef[]> = {
  calibration: [],
  twin_mirrors: [],
  roche_slingshot: [],
  grand_harmonic: [],
  velvet_shear: [],
  vulcan_caldera: [],
  borealis_fjord: [],
  free_flight: [],
};
const _entriesByWorld: Record<FlightWorld, AtlasEntry[]> = {
  calibration: [],
  twin_mirrors: [],
  roche_slingshot: [],
  grand_harmonic: [],
  velvet_shear: [],
  vulcan_caldera: [],
  borealis_fjord: [],
  free_flight: [],
};
const _crownPadSitesByWorld: Record<FlightWorld, SecretSiteDef[]> = {
  calibration: [],
  twin_mirrors: [],
  roche_slingshot: [],
  grand_harmonic: [],
  velvet_shear: [],
  vulcan_caldera: [],
  borealis_fjord: [],
  free_flight: [],
};

for (let i = 0; i < SECRET_SITES.length; i++) {
  const s = SECRET_SITES[i];
  _secretById[s.id] = s;
  _secretsByWorld[s.worldId].push(s);
  if (s.requiresCrownPad) _crownPadSitesByWorld[s.worldId].push(s);
}
for (let i = 0; i < ATLAS_ENTRIES.length; i++) {
  const e = ATLAS_ENTRIES[i];
  _entriesByWorld[e.worldId].push(e);
}
for (let i = 0; i < FLIGHT_WORLDS.length; i++) {
  const w = FLIGHT_WORLDS[i];
  Object.freeze(_secretsByWorld[w]);
  Object.freeze(_entriesByWorld[w]);
  Object.freeze(_crownPadSitesByWorld[w]);
}

export const SECRET_SITE_BY_ID: Readonly<Record<string, SecretSiteDef | undefined>> =
  Object.freeze(_secretById);

export const SECRET_SITES_BY_WORLD: Readonly<Record<FlightWorld, readonly SecretSiteDef[]>> =
  Object.freeze(_secretsByWorld);

export function isSecretSiteId(id: string): id is SecretSiteId {
  return Object.prototype.hasOwnProperty.call(_secretById, id);
}

export function getSecretsForWorld(worldId: FlightWorld): readonly SecretSiteDef[] {
  return _secretsByWorld[worldId];
}

export function getCrownPadSitesForWorld(worldId: FlightWorld): readonly SecretSiteDef[] {
  return _crownPadSitesByWorld[worldId];
}

export function getAtlasEntriesForWorld(worldId: FlightWorld): readonly AtlasEntry[] {
  return _entriesByWorld[worldId];
}

/**
 * Anti-spoiler filter for navigation lists (`KeyR`, `2:NAV`, HUD waypoints).
 * Any entry marked `hiddenUntilDiscovered: true` is omitted unless its ID is present
 * in `discoveredSet`. Calling without `discoveredSet` hides all secret entries.
 */
export function filterVisibleForNav<T extends { readonly id: string; readonly hiddenUntilDiscovered: boolean }>(
  entries: readonly T[],
  discoveredSet?: ReadonlySet<string>
): T[] {
  const out: T[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.hiddenUntilDiscovered && !(discoveredSet && discoveredSet.has(entry.id))) {
      continue;
    }
    out.push(entry);
  }
  return out;
}

/**
 * Produces an anti-spoiler Atlas card for a Tier-3 secret.
 * Undiscovered cards omit `name` and `pos` so no coordinates or spoiler titles escape.
 */
export function toAntiSpoilerSecretCard(
  entry: SecretSiteDef,
  discoveredSet?: ReadonlySet<string>
): SecretAtlasCard {
  const discovered = Boolean(discoveredSet && discoveredSet.has(entry.id));
  if (discovered) {
    return {
      id: entry.id,
      worldId: entry.worldId,
      tier: 3,
      discovered: true,
      name: entry.name,
      hintTitle: entry.hintTitle,
      regionLabel: entry.regionLabel,
      band: entry.band,
      clue: entry.clue,
      tellKind: entry.tellKind,
      claimMode: entry.claimMode,
      pos: entry.pos,
    };
  }
  return {
    id: entry.id,
    worldId: entry.worldId,
    tier: 3,
    discovered: false,
    hintTitle: entry.hintTitle,
    regionLabel: entry.regionLabel,
    band: entry.band,
    clue: entry.clue,
    tellKind: entry.tellKind,
    claimMode: entry.claimMode,
  };
}

export function createEmptyScannerOutput(): HarmonicScannerOutput {
  return {
    active: false,
    signalStrength: 0,
    bearingCone: 'NONE',
    pulseRateHz: 0,
    resonanceFreqHz: 0,
    tellKind: null,
  };
}

export function createEmptyClaimResult(): SecretClaimResult {
  return {
    claimed: false,
    secretId: null,
    entry: null,
    wrongModeHint: null,
  };
}

/**
 * Evaluates the passive Harmonic Resonance Scanner against undiscovered secrets in `worldId`.
 * Uses repo-standard Y-up yaw convention: `forward = (-sin(yaw), -cos(yaw))`, `right = (cos(yaw), -sin(yaw))`.
 * Returns normalized signal strength `0..1`, bearing-cone hint, audio pulse rate Hz, and NO
 * exact distance, coordinates, secret ID, or secret name.
 */
export function evaluateHarmonicScanner(
  out: HarmonicScannerOutput,
  pos: Readonly<Vec3>,
  headingRad: number,
  worldId: FlightWorld,
  discoveredSet?: ReadonlySet<string>
): HarmonicScannerOutput {
  out.active = false;
  out.signalStrength = 0;
  out.bearingCone = 'NONE';
  out.pulseRateHz = 0;
  out.resonanceFreqHz = 0;
  out.tellKind = null;

  if (
    !Number.isFinite(pos.x) ||
    !Number.isFinite(pos.y) ||
    !Number.isFinite(pos.z) ||
    !Number.isFinite(headingRad)
  ) {
    return out;
  }

  const sites = _secretsByWorld[worldId];
  if (!sites || sites.length === 0) return out;

  const sinH = Math.sin(headingRad);
  const cosH = Math.cos(headingRad);
  const fwdX = -sinH;
  const fwdZ = -cosH;
  const rightX = cosH;
  const rightZ = -sinH;

  let bestStrength = 0;
  let bestCone: ScannerBearingCone = 'NONE';
  let bestFreq = 0;
  let bestTell: WorldTellKind | null = null;

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    if (discoveredSet && discoveredSet.has(site.id)) continue;

    const dx = site.pos.x - pos.x;
    const dy = (site.pos.y - pos.y) * 0.35;
    const dz = site.pos.z - pos.z;
    const weightedDist = Math.hypot(dx, dy, dz);
    if (weightedDist > site.scannerRadiusM) continue;

    const prox = clamp(1 - weightedDist / site.scannerRadiusM, 0, 1);
    const strength = prox * prox * 0.35 + prox * 0.65;
    if (strength <= bestStrength) continue;

    bestStrength = strength;
    bestFreq = site.scannerFreqHz;
    bestTell = site.tellKind;

    const hDist = Math.hypot(dx, dz);
    if (hDist < 4) {
      bestCone = 'AHEAD';
    } else {
      const dotFwd = dx * fwdX + dz * fwdZ;
      const dotRight = dx * rightX + dz * rightZ;
      const absRight = Math.abs(dotRight);
      if (dotFwd >= absRight) {
        bestCone = 'AHEAD';
      } else if (dotFwd <= -absRight) {
        bestCone = 'BEHIND';
      } else if (dotRight > 0) {
        bestCone = 'RIGHT';
      } else {
        bestCone = 'LEFT';
      }
    }
  }

  if (bestStrength > 0) {
    out.active = true;
    out.signalStrength = bestStrength;
    out.bearingCone = bestCone;
    out.pulseRateHz = 0.6 + bestStrength * 5.9;
    out.resonanceFreqHz = bestFreq;
    out.tellKind = bestStrength >= 0.45 ? bestTell : null;
  }

  return out;
}

const _defaultClaimOut = createEmptyClaimResult();

/**
 * Checks whether the player physically claims an undiscovered secret at `ctx.pos`.
 * Enforces `< 100 m` claim radius, required physical claim mode, and optional
 * `waterDepthM` / `aglM` sanity checks for submerged and low-pass secrets.
 */
export function checkSecretDiscoveryClaim(
  ctx: SecretClaimContext,
  out: SecretClaimResult = _defaultClaimOut
): SecretClaimResult {
  out.claimed = false;
  out.secretId = null;
  out.entry = null;
  out.wrongModeHint = null;

  if (
    !Number.isFinite(ctx.pos.x) ||
    !Number.isFinite(ctx.pos.y) ||
    !Number.isFinite(ctx.pos.z)
  ) {
    return out;
  }

  const sites = _secretsByWorld[ctx.worldId];
  if (!sites || sites.length === 0) return out;

  let wrongHint: SecretClaimMode | null = null;
  let nearestDist = Infinity;

  for (let i = 0; i < sites.length; i++) {
    const site = sites[i];
    if (ctx.discoveredSet && ctx.discoveredSet.has(site.id)) continue;

    const dx = site.pos.x - ctx.pos.x;
    const dy = site.pos.y - ctx.pos.y;
    const dz = site.pos.z - ctx.pos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist > site.claimRadiusM) continue;

    if (ctx.activeMode !== site.claimMode) {
      if (dist < nearestDist) {
        nearestDist = dist;
        wrongHint = site.claimMode;
      }
      continue;
    }

    if (site.claimMode === 'submerged' && ctx.waterDepthM !== undefined && ctx.waterDepthM < 1.5) {
      continue;
    }
    if (site.claimMode === 'low_pass' && ctx.aglM !== undefined && ctx.aglM > 95) {
      continue;
    }

    out.claimed = true;
    out.secretId = site.id;
    out.entry = site;
    out.wrongModeHint = null;
    return out;
  }

  out.wrongModeHint = wrongHint;
  return out;
}
