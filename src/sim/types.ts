import type { FlightReceipt } from './flightEnergy';
import type { FlightState } from './flightMastery';
import type { Quat, Vec3 } from './math';
import type { AeroelasticWingState } from './aeroelastic';
import type { AvionicsState } from './avionics';
import type { PilotPhysiologyState } from './pilotPhysiology';
import type { PropulsionState, ThrottleDetentId } from './propulsion';
import type { LightingTimePreset } from './shadowProbe';
import type { AeroThermoState } from './thermodynamics';
import type {
  BiomeWeights,
  ScenicLandmarkDef,
  ScenicLandmarkKind,
  TerrainBiomeId,
  TerrainConfig,
  TerrainSample,
  WaterfallClearProfileSample,
} from './terrain';
import type {
  ClimateConfig,
  ClimateSample,
  ClimateTreeStyle,
  WaterfallDef,
  WorldClimateId,
} from './climate';
import type {
  GravitySample,
  HorizonPlanetDef,
  OrbitingBodyDef,
  OrbitingBodyRuntime,
  PlanetAppearanceId,
  PlanetarySystemDef,
} from './gravity';

export type {
  BiomeWeights,
  LightingTimePreset,
  ScenicLandmarkDef,
  ScenicLandmarkKind,
  TerrainBiomeId,
  TerrainConfig,
  TerrainSample,
  WaterfallClearProfileSample,
  WorldClimateId,
  ClimateTreeStyle,
  WaterfallDef,
  ClimateConfig,
  ClimateSample,
  PlanetAppearanceId,
  OrbitingBodyDef,
  OrbitingBodyRuntime,
  HorizonPlanetDef,
  PlanetarySystemDef,
  GravitySample,
};

export type CraftTierId = 'sol_drifter' | 'velvet_saucer' | 'stardust' | 'chronos_dart';
export type SurfaceWakeKind = 'none' | 'water' | 'snow' | 'sand' | 'foliage';
export type FlightLawMode = 'SAS' | 'TRIM_HOLD' | 'DIRECT';

export interface RawKeyState {
  /** RCS lever deflections (right, up, forward). Only used in a passage. */
  jets?: Vec3;
  meteredPitch?: boolean; // Pilot just selected a fixed-duration pitch stroke
  finePitch?: boolean; // Pilot-selected short travel on a manual Stardust stroke
  fineRoll?: boolean;
  pitchUp: boolean;
  pitchDown: boolean;
  rollLeft: boolean;
  rollRight: boolean;
  yawLeft: boolean;
  yawRight: boolean;
  throttleUp: boolean;
  throttleDown: boolean;
  throttleCut?: boolean; // Instant idle cut (0% GLIDE) when in persistent throttle mode
  throttleMode?: 'persistent' | 'momentary'; // Persistent holds lever setting on release; momentary preserves legacy spool-down
  boost?: boolean; // Cohesive Laminar Afterburner Boost (Ctrl / Right-Click / Double-Tap Shift)
  signature: boolean; // Space: T1 Air-brake/Flap-snap | T2 Coanda Vector Burst | T3 Plasma-Sheath Sculpt
  resonanceLock: boolean; // F / J: Hold to Resonance Lock
  fireDisc: boolean; // K / Enter: Fire fluid-advected Harmonic Toroid Disc
  toggleGovernor?: boolean;
  toggleAntiIce?: boolean; // I: toggle bleed-air anti-ice / pitot-heat (edge)
  cycleFlightLaw?: boolean; // H: cycle 3-mode flight law SAS -> TRIM_HOLD -> DIRECT (edge)
  trimUp?: boolean; // T: roll the pitch-trim wheel nose-up (held)
  trimDown?: boolean; // G: roll the pitch-trim wheel nose-down (held)
  trimReset?: boolean; // B: auto-level / re-trim for level laminar flight (edge)
  pilotBrace?: boolean; // U: active AGSM anti-G straining maneuver brace (held)
  mountToggle?: boolean; // O: mount/dismount parked craft (edge)
  deployHoverboard?: boolean; // 4: deploy amphibious hoverboard speeder (edge)
  deployWindsurf?: boolean; // 5: deploy amphibious hydro-foil/mag-skate windsurfer (edge)
  toggleSpeederCam?: boolean; // 6: toggle speeder camera mode (edge)
}

export interface ControlState {
  pitchCommand?: number; // signed requested pressure before the stick springs back
  meteredPitch?: boolean; // One-shot announcement to the instructor
  shortThrow?: boolean; // Current manual O pressure, for instruction selection
  pitch: number; // -1 (nose down) .. +1 (nose up)
  roll: number; // -1 (roll left) .. +1 (roll right)
  yaw: number; // -1 (yaw left / slide left) .. +1 (yaw right / slide right)
  throttle: number; // 0 .. 1 live spooled turbine power output
  throttleLever?: number; // 0 .. 1 persistent cockpit throttle quadrant lever setting
  boostRequested?: boolean; // Live boost button state
  signature: number; // 0 .. 1 smoothly ramped craft signature verb
  resonanceLock: boolean;
  firePressed: boolean;
  governorActive: boolean;
  qStiffness: number; // 0..1 dynamic-pressure control heaviness (drives IK hand effort)
  stickShaker: number; // 0..1 physical stall shaker amplitude
  wingRockSalutePulse: boolean; // true for 1 tick when rapid A-D-A salute completes
  saluteProgress: number; // internal tracking
  _saluteSeq: number;
  _saluteTimer: number;
  _lastRollDir: number;
  _prevFireRaw: boolean;
  // --- Pitch trim & hydromechanical SAS (fidelity pass) ---
  trimPitch: number; // -1 (full nose-down trim) .. +1 (full nose-up trim); physically biases elevator / rim balance
  trimWheelAngle: number; // Accumulated trim-wheel rotation (rad) for cockpit animation
  trimRateDir: number; // -1, 0, +1 — current trim wheel motion (drives left-hand flick)
  trimResetPulse: boolean; // true for 1 tick when B re-trim was requested
  fireHeld: boolean; // Raw K held (thumb trigger squeeze animation)
  sasAuthority: number; // 0..1 live magnitude of SAS series-actuator command (cockpit lamp)
  // --- Interactive bleed-air anti-ice & 3-mode flight control law (Item 4) ---
  antiIceEnabled: boolean; // Bleed-air wing/canopy anti-ice + pitot heat (-8% thrust)
  flightLaw: FlightLawMode; // 'SAS' | 'TRIM_HOLD' | 'DIRECT'
  _holdPitchRad?: number; // Latched pitch attitude for TRIM_HOLD (rad)
  _holdBankRad?: number; // Latched bank angle for TRIM_HOLD (rad)
  _holdEngaged?: boolean; // True when stick is neutral & TRIM_HOLD is actively holding attitude
  _rawPitch?: number; // Linear pre-shaped pitch axis state (-1..+1)
  _rawRoll?: number; // Linear pre-shaped roll axis state (-1..+1)
  _rawYaw?: number; // Linear pre-shaped yaw axis state (-1..+1)
}

export interface CraftUpgrades {
  governorStripped: boolean;
  counterRotatingRotor: boolean; // T2: cancels Avrocar gyroscopic precession
  harmonicCapacitor: boolean; // Faster disc recharge + stronger beat overdrive
  vortexSculptor: boolean; // Stronger trailing wake & sculpted rings
  laminarBoundaryPump?: boolean; // Active boundary-layer suction: +1.8 deg AoA separation delay & -10% parasitic drag
}

export interface FlowSample {
  velocity: Vec3; // World-space ambient + wake fluid velocity (m/s)
  density: number; // Local air density rho (kg/m^3)
  turbulence: number; // 0..1 local shear / wake core turbulence intensity
  shearProximity: number; // 0..1 proximity to a disco shear floor boundary
  shearDeltaU: number; // Wind-speed jump across nearest shear layer (m/s)
  thermalUpdraft: number; // Local upward thermal velocity (m/s)
  foreignWake?: Vec3; // Signed sum of other aircraft’s trailing filaments, excluding rings (m/s)
  wakeUpwash: number; // Positive when riding outboard vortex upwash (goose-formation)
  wakeCoreHazard: number; // 0..1 when inside a rival's spinning vortex core
  wakeOwnerId: string | null; // Owner of strongest influencing wake
  // --- Planetary terrain aerodynamic flow additions ---
  ridgeLift?: number; // Orographic upward deflection wind from ridges (m/s)
  leeSink?: number; // Leeward mountain-wave downward sink magnitude (m/s)
  rotorTurbulence?: number; // 0..1 trapped leeward hydraulic rotor turbulence severity
  venturiBoost?: number; // Canyon Venturi airflow speedup magnitude (m/s)
  terrainAgl?: number; // Altitude above local terrain elevation (m)
}

export interface VortexSegment {
  id: number;
  ownerId: string;
  p0: Vec3;
  p1: Vec3;
  gamma: number; // Circulation Γ (m^2/s), signed (+ right tip, - left tip)
  coreRadius: number; // Lamb-Oseen core radius r_c (m)
  age: number; // Seconds since shed
  maxAge: number;
  isRing: boolean; // True when Crow instability pinches into neon ring or T3 sculpted ring
  ringCenter?: Vec3;
  ringNormal?: Vec3;
  ringRadius?: number;
}

export interface ShearLayerDef {
  id: string;
  altitude: number; // Y coordinate (m)
  thickness: number; // Transition half-thickness (m)
  upperWind: Vec3; // Wind velocity above the disco floor
  lowerWind: Vec3; // Wind velocity below the disco floor
  radius: number; // Horizontal extent of the light-up disco floor
  centerX: number;
  centerZ: number;
  phaseOffset: number;
  billows?: { crestZ: number; wavelength: number; depth: number; peak: number; span: number };
}

export interface ThermalColumnDef {
  id: string;
  x: number;
  z: number;
  baseY: number;
  topY: number;
  radius: number;
  peakUpdraft: number; // m/s
}

export interface AircraftAeroTelemetry {
  airspeed: number; // |v_rel| (m/s)
  dynamicPressure: number; // q = 0.5 * rho * V^2 (Pa)
  alpha: number; // Angle of attack (rad)
  beta: number; // Sideslip angle (rad)
  alphaDot: number; // d(alpha)/dt (rad/s)
  cl: number; // Net effective lift coefficient
  cd: number; // Net effective drag coefficient
  separationX: number; // Goman-Khrabrov attached flow fraction x in [0, 1] (1 = attached, 0 = separated)
  stallMargin: number; // 0..1 (1 = deep laminar, 0 = stalled)
  buffet: number; // 0..1 stall buffet vibration
  gLoad: number; // Signed hull proper acceleration in standard g
  energyBudget?: FlightReceipt; // Available after the first integrated step
  specificEnergy: number; // h + V^2 / (2g) (m)
  energyRate: number; // dE/dt (m/s) — positive during dynamic soaring / upwash!
  laminarFlowScore: number; // 0..1 instantaneous flow harmony metric
  coandaSectors: number[]; // Length 8: per-sector attachment 0..1 (real data for T2 EQ bars!)
  wakeIntensity: number; // Current shed Γ magnitude
  isStalled: boolean;
  soarBoostPulse: number; // Decaying pulse when harvesting shear crossing energy
  // --- Planetary terrain & gravity telemetry additions ---
  agl?: number; // Altitude above local terrain elevation (m)
  groundEffectFactor?: number; // 0..1 Wieselsberger ground-effect proximity metric
  ridgeLift?: number; // Orographic ridge updraft experienced by craft (m/s)
  leeSink?: number; // Leeward mountain-wave sink experienced by craft (m/s)
  rotorTurbulence?: number; // 0..1 leeward trapped rotor turbulence severity
  venturiBoost?: number; // Canyon Venturi airflow speedup experienced by craft (m/s)
  localG?: number; // Composite local gravity magnitude in standard g (|g_vec| / 9.80665)
  gravityWellPull?: number; // 0..1 normalized pull intensity of dominant orbiting planetoid
  dominantBodyDir?: Vec3; // Unit vector from craft toward strongest orbiting planetoid
  dominantBodyName?: string | null; // Display name of strongest orbiting planetoid
  slingshotPulse?: number; // Decaying pulse when harvesting periapsis orbital slingshot energy
  terrainProximityWarn?: boolean; // True when terrain clearance or forward closure triggers GPWS warning
  forwardTerrainProfile?: number[]; // Forward-looking relative elevations (terrainHeight - pos.y) in m for CRT radar
  // --- Living world climate & hydrology telemetry additions ---
  tempC?: number; // Local outside air temperature (°C)
  humidity?: number; // Local relative humidity (0..1)
  rainOnGlass?: number; // 0..1 canopy raindrop streak intensity
  mistOnGlass?: number; // 0..1 canopy mist/condensation intensity
  seaSprayOnGlass?: number; // 0..1 sea/river spray on canopy when skimming low over water
  frostOnGlass?: number; // 0..1 canopy ice/frost buildup when tempC < -1°C & humid
  dustOnGlass?: number; // 0..1 desert dust/sand film intensity
  inCloudFactor?: number; // 0..1 volumetric cumulus cloud immersion
  overWater?: boolean; // True when flying over river, lagoon, oasis, or ocean surface
  waterDepth?: number; // Local surface-to-bed distance in metres, including while airborne
  diveHeld?: boolean; // Conscious nose-down input at contact, before stick smoothing
  waterfallProximity?: number; // 0..1 proximity to nearest plunging cliff waterfall mist zone
  climateId?: WorldClimateId; // Active world climate preset ID
  icingFactor?: number; // 0..1 active alpine wing icing severity
  // --- Aeroelasticity, compressibility & asymmetric per-strip stall telemetry ---
  machNumber?: number; // Local true Mach number V / a(T)
  speedOfSound?: number; // Local ideal-gas speed of sound a(T) (m/s)
  prandtlGlauertFactor?: number; // Subsonic compressibility lift-slope multiplier 1 / sqrt(1 - M^2)
  tailDownwashRad?: number; // Convectively lagged wing downwash angle at horizontal tail (rad)
  leftWingSepX?: number; // Port wing area-weighted attached flow fraction [0, 1]
  rightWingSepX?: number; // Starboard wing area-weighted attached flow fraction [0, 1]
  wingBendLeftRad?: number; // Port cantilever aeroelastic dihedral bend deflection (rad, + = upward)
  wingBendRightRad?: number; // Starboard cantilever aeroelastic dihedral bend deflection (rad, + = upward)
  wingFlutterLeftRad?: number; // Port aeroelastic stall-buffet flutter deflection (rad)
  wingFlutterRightRad?: number; // Starboard aeroelastic stall-buffet flutter deflection (rad)
  // --- Aerodynamic thermodynamics & ground-effect downwash surface wakes ---
  dewpointC?: number; // Magnus-Tetens local dewpoint temperature (°C)
  suctionTempC?: number; // Isentropic cooled air temperature at upper-wing/LEX suction peak (°C)
  condensationIntensity?: number; // 0..1 dewpoint-driven wing/LEX vapor cone intensity
  tipVortexCondensation?: number; // 0..1 wingtip vortex-core condensation intensity
  condensationSpanFraction?: number; // 0..1 spanwise wing condensation coverage
  downwashSpeedMs?: number; // m/s induced downwash speed reaching local terrain/water surface
  surfaceWakeIntensity?: number; // 0..1 ground-effect spray/snow/sand/foliage wake intensity
  surfaceWakeKind?: SurfaceWakeKind; // Active surface medium stirred by wing downwash
  surfaceWakeRadiusM?: number; // m lateral spread radius of counter-rotating wake track
  // --- Pitot-static pneumatic instrumentation & bleed-air avionics telemetry (Item 4) ---
  indicatedAirspeedMs?: number; // Pitot-lagged, compressibility-corrected & pitot-ice-affected IAS (m/s)
  trueAirspeedMs?: number; // True airspeed TAS (m/s)
  densityAltitudeM?: number; // True ISA density altitude from local air density (m)
  pitotIcingFactor?: number; // 0..1 pitot-probe blockage when anti-ice is OFF in freezing clouds
  antiIceActive?: boolean; // True when bleed-air anti-ice / pitot-heat switch is ON
  flightLawMode?: FlightLawMode; // Active flight control law ('SAS' | 'TRIM_HOLD' | 'DIRECT')
  bleedThrustLossFrac?: number; // Fractional thrust diverted to bleed-air anti-ice (0 or 0.08)
  needleJitterRad?: number; // Aerodynamic buffet + rotor mechanical dial needle tremor (rad)
  // --- Solar cliff/arch occlusion & desert heat-haze telemetry (Item 5) ---
  directSunlight?: number; // 0..1 direct sunlight reaching cockpit (0 = cliff/arch shade, 1 = sunlit)
  heatShimmer?: number; // 0..1 convective desert heat-haze shimmer over sunlit floor
  // --- Persistent Throttle, Cohesive Boost & Apex-Style Energy Chain telemetry (Item A) ---
  throttleLever?: number; // 0..1 physical persistent throttle quadrant lever setting
  throttleDetent?: ThrottleDetentId; // Active quadrant detent ('IDLE' | 'CRUISE' | 'MIL' | 'MAX')
  boostCharge?: number; // 0..1 rechargeable laminar boost capacitor
  boostLevel?: number; // 0..1 live ramped afterburner output
  boostActive?: boolean; // True while afterburner boost is actively burning
  boostOverheated?: boolean; // True during post-depletion cooldown lockout
  whipCarvePulse?: number; // 0..1 decaying Apex Whip-Carve turn-exit snap-surge pulse
  whipPrimed?: boolean; // True when high-G carve / signature verb has primed an Apex Whip window
  momentumChain?: number; // 0..3 Flow Momentum chained skill level
  boostHarvestRate?: number; // 0..1 normalized environmental/gravity capacitor recharge intensity
  // --- Two-Stage High-G Physiology & Ultra-G G-LOC Blackout telemetry (Item B) ---
  cerebralPerfusion?: number; // 0..1 arterial G-tolerance reserve (1.0 healthy -> 0.0 G-LOC)
  adrenalineIntensity?: number; // 0..1 visceral exhilaration in 3.2G..7.5G sweet spot (no vision dimming!)
  greyoutFactor?: number; // 0..1 ultra-G (>7.5G) tunnel greyout progression
  blackoutFactor?: number; // 0..1 full G-LOC blackout + ALOC wake-up bloom
  redoutFactor?: number; // 0..1 harsh negative-G (<-2.6G) redout haze
  earMuffleFactor?: number; // 0..1 audio muffling & arterial heartbeat prominence
  glocActive?: boolean; // True while pilot is unconscious & controls are slumped/unresponsive
  glocRecovering?: boolean; // True during post-blackout ALOC wake-up recovery window
  // --- Expanded Gravity-Well, Tidal Saddle & Binary Slingshot telemetry (Item C) ---
  oberthWindowFactor?: number; // 0..1 live Oberth periapsis burn readiness inside shell
  oberthMultiplier?: number; // 1.0..2.2 live kinetic delta-V multiplier inside periapsis shell
  tidalSaddleFactor?: number; // 0..1 micro-G / zero-G tidal cancellation pocket between planet & moon(s)
  binaryTidalStrength?: number; // 0..1 competing multi-body gravitational gradient intensity
  dominantBodyCircularSpeed?: number; // m/s local circular orbital speed around dominant moon
  slingshotChain?: number; // 0..4 consecutive chained orbital slingshots (escalates on binary body hops!)
  // --- Reentry, Karman interface, AGSM physiology, flow chain & Chronos-X waverider telemetry ---
  reentryHeatFactor?: number; // 0..1 normalized atmospheric reentry thermal heating
  maxQFactor?: number; // 0..1 normalized Max-Q structural load
  karmanFraction?: number; // 0..1+ altitude fraction toward effective Karman orbital interface
  agsmActive?: boolean; // True while active AGSM anti-G straining maneuver brace (KeyU) is engaged
  pilotStamina?: number; // 0..1 pilot muscular stamina reserve for AGSM bracing
  pilotHeartRateBpm?: number; // Pilot heart rate (bpm) driven by G-load, adrenaline & exertion
  pilotBreathRateHz?: number; // Pilot respiration cycle frequency (Hz)
  pilotThermalStress?: number; // 0..1 cockpit/reentry pilot thermal stress load
  flowChainRank?: number; // 0..10 active chained skill rank
  flowChainTimer?: number; // Seconds remaining before active flow chain decays
  lastSkillSequence?: string; // Compact readout of the latest chained skill sequence
  suctionPumpActive?: boolean; // True when boundary-layer suction pump upgrade is actively bleeding flow
  shockCompression?: number; // 0..1 Chronos-X shock-wave compression lift factor
  hydrofoilTrim?: number; // 0..1 Chronos-X active hydrofoil water-skimming trim
  boundaryLayerSuction?: number; // 0..1 live boundary-layer suction intensity
  timingGrade?: '' | 'CLEAN' | 'PERFECT'; // Timing-grade cue for skill maneuvers
  atmosphereLayer?: 'TROPOSPHERE' | 'STRATOSPHERE' | 'MESOSPHERE' | 'EXOSPHERE'; // Active atmospheric stratum
  entryCorridor?: 'OPTIMAL' | 'STEEP' | 'SHALLOW'; // Atmospheric re-entry corridor status
  breakoutDeltaVMs?: number; // Estimated delta-V (m/s) toward orbital breakout
  motorSteadiness?: number; // 0..1 pilot control/motor steadiness metric
  worldVolcanicFactor?: number; // 0..1 active world volcanic intensity factor
  worldAuroraFactor?: number; // 0..1 active world polar aurora intensity factor
  nearArchThread?: boolean; // True when threading a real arch, bridge, or gap passage
}

export interface AircraftState {
  flight?: FlightState;
  id: string;
  name: string;
  isPlayer: boolean;
  tier: CraftTierId;
  upgrades: CraftUpgrades;
  pos: Vec3;
  vel: Vec3;
  quat: Quat;
  omega: Vec3; // Body-frame angular velocity (rad/s)
  mass: number;
  inertia: Vec3; // Diagonal principal moments of inertia (Ix, Iy, Iz)
  wingspan: number;
  wingArea: number;
  harmony: number; // 0..100 (replaces HP — reaches 0 => Decoherence!)
  maxHarmony: number;
  decohered: boolean;
  lockProgress: number; // 0..1 Resonance Lock intensity currently being applied by this craft
  lockedTargetId: string | null;
  discCooldown: number; // Seconds until next Harmonic Disc shot
  controls: ControlState;
  aero: AircraftAeroTelemetry;
  flowSample: FlowSample;
  // Persistent aerodynamic internal state
  _gkSeparationX: number; // Goman-Khrabrov separation state x
  _wagnerClLag: number; // Unsteady Wagner lift lag state
  _prevAlpha: number;
  _prevSpecificEnergy: number;
  _lastShearSide: number; // -1 below, +1 above nearest shear floor
  _coandaAttachment: number[]; // Length 8 hysteresis state for T2 Avrocar
  _vortexEmitAccum: number;
  _prevLeftTip: Vec3 | null;
  _prevRightTip: Vec3 | null;
  _flowStreakSec: number; // Consecutive seconds in clean laminar flow
  _stalledTimer: number; // Seconds spent currently stalled
  _icingFactor?: number; // Accumulated wing icing severity in [0, 1]
  _stripSeparationX?: number[]; // Independent per-strip Goman-Khrabrov separation x (6 main wing strips)
  _stripPrevAlpha?: number[]; // Independent per-strip previous AoA for local d(alpha)/dt
  _tailDownwashRad?: number; // Convectively lagged horizontal tail downwash angle (rad)
  _aeroelastic?: AeroelasticWingState; // Damped 2nd-order port/starboard wing bending & flutter state
  _aeroThermo?: AeroThermoState; // Persistent dewpoint vapor & ground-effect downwash state
  _avionics?: AvionicsState; // Persistent pitot-static lag & pitot-icing avionics state
  _propulsion?: PropulsionState; // Persistent boost capacitor, Apex Whip-Carve & Flow Momentum state
  _physiology?: PilotPhysiologyState; // Persistent two-stage high-G adrenaline & G-LOC blackout state
  // Previous frame pose for smooth 120Hz -> monitor interpolation
  prevPos: Vec3;
  prevQuat: Quat;
}

export interface HarmonicDiscProjectile {
  id: number;
  ownerId: string;
  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  spinAxis: Vec3; // Spin vector for aerodynamic Magnus curve!
  spinRate: number; // rad/s
  radius: number;
  age: number;
  maxAge: number;
  overdrive: boolean; // True when fired on musical downbeat or high laminar Flow (Gold!)
  harmonyImpact: number; // Harmony disruption on hit
  torqueImpulse: number; // Real aerodynamic disturbance torque applied on hit
  trail: Vec3[];
}

export interface CalibrationRing {
  id: string;
  pos: Vec3;
  normal: Vec3;
  radius: number;
  passed: boolean;
  requiresDiscHit?: boolean;
  label: string;
  /** Visual / tutorial role of the gate (drives renderer styling & cockpit highlight). */
  kind?: 'entry' | 'bank' | 'soar' | 'ridge' | 'disc';
  /** Visual bank angle of the hoop (rad, + = right wing down) for banked chevron gates. */
  bankAngle?: number;
  /** Diegetic flight-instructor radio prompt shown when this gate becomes the active step. */
  instructorPrompt?: string;
}

export type TutorialFocus = 'fpm' | 'trim' | 'roll' | 'soar' | 'crt' | 'disc' | null;

export interface HonorEvent {
  time: number;
  kind:
    | 'wing_rock_salute'
    | 'spared_stalled_rival'
    | 'struck_stalled_rival'
    | 'clean_laminar_pass'
    | 'wake_tumble'
    | 'soar_harvest'
    | 'orbital_slingshot';
  delta: number;
  description: string;
}

export interface SimSignals {
  flight?: Readonly<FlightState>;
  simTime: number;
  bpm: number;
  beatPhase: number; // 0..1 within current quarter-note beat
  barIndex: number;
  isDownbeatWindow: boolean; // True within +/- 110ms of a beat!
  playerAirspeed: number;
  playerAlpha: number;
  playerCl: number;
  playerSeparationX: number;
  playerStallMargin: number;
  playerBuffet: number;
  playerEnergyRate: number;
  playerFlowScore: number;
  playerInWake: number;
  playerSoarPulse: number;
  playerResonanceLocking: boolean;
  playerFullFlow: boolean; // Sustained high flow -> triggers Chorus Vocoder Choir!
  playerStalled: boolean;
  recentDiscFire: boolean;
  recentDiscOverdrive: boolean;
  recentHitConfirm: boolean;
  recentSalute: boolean;
  // --- Fidelity pass additions ---
  playerTrimPitch: number; // -1..1
  playerSasActive: boolean;
  playerBeta: number; // sideslip (rad) — slip/skid ball
  playerGLoad: number;
  tutorialStep: number; // index of active calibration gate (0-based), -1 when not in a tutorial
  tutorialFocus: TutorialFocus; // which cockpit instrument the instructor is pointing at
  recentDiscHitRing: boolean; // a disc struck a calibration target this tick (hit-burst VFX)
  hitBurstPos: Vec3 | null; // world position of the latest Harmonic Disc impact (rival or target), else null
  // --- Planetary terrain & gravity signal additions ---
  playerAgl?: number; // Player altitude above ground level (m)
  playerGroundEffect?: number; // 0..1 Wieselsberger ground-effect proximity
  playerRidgeLift?: number; // Orographic ridge updraft (m/s)
  playerVenturiBoost?: number; // Canyon Venturi wind speedup (m/s)
  playerLocalG?: number; // Local composite gravity in standard g
  playerGravityPull?: number; // 0..1 orbiting planetoid gravity well pull
  playerSlingshotPulse?: number; // 0..1 decaying periapsis slingshot harvest pulse
  playerTerrainWarn?: boolean; // GPWS terrain proximity warning active
  recentTerrainScrape?: boolean; // One-tick edge when craft scraped/bounced off terrain surface
  recentSlingshot?: boolean; // One-tick edge when craft completed an orbital periapsis slingshot
  // --- Living world climate & hydrology signal additions ---
  tempC?: number;
  humidity?: number;
  rainOnGlass?: number;
  mistOnGlass?: number;
  seaSprayOnGlass?: number;
  frostOnGlass?: number;
  dustOnGlass?: number;
  inCloudFactor?: number;
  overWater?: boolean;
  waterfallProximity?: number;
  waterfallPan?: number; // -1 full left ear to +1 full right ear relative to player cockpit
  waterfallForward?: number; // -1 directly aft to +1 directly ahead relative to player cockpit (for 360° binaural head tracking)
  recentWaterSplash?: boolean; // Hydrodynamic water-skip splash event (distinct from rock scrape)
  icingFactor?: number; // 0..1 active alpine wing icing severity
  climateId?: WorldClimateId;
  // --- Item A: Persistent Throttle, Boost & Apex Whip signals ---
  playerBoostLevel?: number; // 0..1 live afterburner boost intensity
  playerBoostCharge?: number; // 0..1 boost capacitor charge
  playerMomentumChain?: number; // 0..3 active Flow Momentum chain
  recentWhipCarve?: boolean; // One-tick edge when an Apex Whip-Carve snaps
  recentThrottleDetent?: boolean; // One-tick edge when throttle lever crosses a quadrant detent
  // --- Item B: Two-Stage High-G Physiology & G-LOC signals ---
  playerAdrenaline?: number; // 0..1 visceral 3.2G..7.5G adrenaline intensity
  playerCerebralPerfusion?: number; // 0..1 arterial G-tolerance reserve
  playerGreyout?: number; // 0..1 >7.5G tunnel greyout
  playerBlackout?: number; // 0..1 G-LOC blackout + wake bloom
  playerRedout?: number; // 0..1 negative-G redout
  playerEarMuffle?: number; // 0..1 physiological audio low-pass muffle
  playerGlocActive?: boolean; // True while pilot is blacked out
  recentGlocEnter?: boolean; // One-tick edge when entering G-LOC blackout
  recentGlocWakeUp?: boolean; // One-tick edge when regaining consciousness after G-LOC
  // --- Item C: Expanded Gravity-Well, Tidal Saddle & Binary Slingshot signals ---
  playerOberthWindow?: number; // 0..1 periapsis burn window readiness
  playerOberthMultiplier?: number; // 1.0..2.2 live Oberth burn multiplier
  playerTidalSaddle?: number; // 0..1 micro-G / zero-G tidal saddle pocket intensity
  playerSlingshotChain?: number; // 0..4 active chained binary slingshot count
  vehicleMode?: 'aircraft' | 'hoverboard' | 'windsurf' | 'on_foot' | 'boarding';
}

export interface EncounterRuntimeState {
  encounterId: string;
  title: string;
  subtitle: string;
  phase: 'intro' | 'active' | 'victory' | 'decohered';
  elapsed: number;
  honorScore: number; // 0..100 starting at 50
  honorEvents: HonorEvent[];
  calibrationRings: CalibrationRing[];
  stallRecoveryCompleted: boolean;
  soarCrossingsCompleted: number;
  saluteAcknowledged: boolean;
  hudDisabledPureFlow: boolean;
  skylabActive: boolean;
  skylabProgress: number; // 0..1 across sky
  xpEarned: number;
  creditsEarned: number;
  // --- Planetary & technical terrain runtime metadata ---
  planetName?: string;
  planetSubtitle?: string;
  surfaceGravity?: number;
  terrainBiome?: TerrainBiomeId;
  slingshotsCompleted?: number;
  canyonVenturiTime?: number;
  ridgeLiftTime?: number;
}
