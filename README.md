# LAMINAR // 79

A keyboard-first 3D first-person retro-disco UFO flight simulator built with **TypeScript**, **Three.js**, **Vite**, and a **120 Hz flight simulation** spanning air, water and multi-body gravity.

---

## Highlights

- **120 Hz Pure-TypeScript Flight & Fluid Mechanics (`src/sim/`):**
  - Blade-element & Coandă radial aerodynamics, Goman–Khrabrov dynamic stall & Wagner unsteady lift lag, Wieselsberger ground effect, Venturi acceleration, ridge lift, thermal/geothermal updrafts, physical airframe icing degradation, and Magnus-force spinning Harmonic Discs.
  - **Persistent throttle** holds the last lever position. Press `0` to spool down and glide.
  - **N-body planetary & lunar gravity:** execute Oberth periapsis slingshots around orbiting moons (`PHOBOS-54`, `MIRROR-I/II`, `CHRONOS-79`).
- **Eight connected flight worlds (`src/sim/terrain.ts`, `src/sim/climate.ts`):**
  - **Aurelia-79** — Sweeping turquoise alpine glacial tarn amphitheater, jagged Matterhorn/Dolomite peaks, twin faceted Ice Sky-Arches, braided cataracts, and craggy granite geodesic observatories.
  - **Calypso-4** — Flooded emerald rainforest delta, sheer Roraima Tepuis with layered jungle canopies, vine-hung limestone Karst Sky-Bridge, braided cliff waterfalls, and flying macaw flocks.
  - **Pelagia-54** — Boundless sapphire Pacific swells with local-gravity wave-group dispersion (`5.6 m/s²`), Bora-Bora turquoise coral lagoon, palm-fringed coral motu islets, surf-ringed Giant's Causeway basalt Sea-Arches, gliding manta shadows, steaming volcanic caldera, and a 1979 offshore oceanographic rig & Fresnel lighthouse.
  - **Orion-79** — Twilight fractured slate ridges and sapphire crater tarn beneath the Roche saddle between moving Castor and Pollux. Watch for the violet zero-G pocket as their gravitational fields compete.
  - **Sahara-Prime** — Boundless golden Erg sand sea, Navajo-red Monument Valley buttes, terracotta Desert Arch, scalloped rocky Artesian Oasis Cove with braided waterfalls & palms, Bonneville mirror salt playa, and a 64-heliostat solar mirror tower.
  - **Gaia-79** — Grand Multi-Biome Traverse sanctuary uniting all climates in one open world (`8.8 m/s²` ocean swell dispersion).
  - **Vulcan-79** — Obsidian caldera, columnar basalt crags, geothermal crater lake, ash/ember scatter, and violent 24 m/s thermal plumes (`1.12 g`).
  - **Borealis-9** — Sub-zero twilight fjord (`-14°C`), tabular icebergs, shimmering emerald-violet Aurora Borealis curtains, and airframe icing tests (`0.94 g`).
- **Four bespoke craft, signature cockpit finishes & 3D Embodied Pilot (`src/cockpit/`, `src/render/`):**
  - **MK-I Sol-Drifter** (crisp aerospace brushed aluminum & warm walnut), **Type-77 Velvet Saucer** (rich royal disco-plum velvet, iridescent lilac alloy & polished gold), **Vortex-9 Stardust** (glossy clearcoat obsidian lacquer & burnished liquid gold), and **CHRONOS-X Chronos Dart** (anodized emerald-titanium waverider with Shock-Wave Compression & Hydrofoil Trim).
  - Articulated silver-lamé gloved 2-bone IK hands on an embodied 3D pilot rig, live rear-view mirror, open-front Whiskey Compass, 10-lamp Master Caution CWP, 1979 VHF Radio Stack (`243.00 WING // 121.50 GRD`), and real-depth FOV-invariant 3D pilot helmet + pure collimated optical HMD (zero opaque floating HTML cards).
  - **3-Mode Tactical CRT MFD (`1` / `2` / `3` / `Tab` or click 3D CRT):**
    1. `1:AERO` — Gold hull and cyan seat loads, remaining support, 6-second peak-G trace, and a pale comparison trace. Press `1` again in air for the `CL-α` dynamic stall polar with `L/D MAX` glide diamond, icing-shifted `α_stall`, and 4.0-second terrain pull-up trajectory.
    2. `2:NAV RADAR` — 360° Doppler lift, landmark, gate, and rival scope.
    3. `3:ORBIT` — Gravitational potential and Oberth periapsis slingshot planner.
  - **Raycast-clickable 3D cockpit controls:** click the VHF radio (or press `R`) for live Laminar Wing tactical lift & arch vectors, click CWP pods for a 10-channel BITE test, click/scroll the Trim Wheel, toggle hands-free Cruise Throttle or Split Flaps, or click the Rear-View Mirror (or press `` ` ``) for a 6-o'clock tail check.
- **Amphibious Land & Ocean Speeders (`src/speeders/`, `src/surface/`):**
  - Press `O` to dismount/mount any of the 4 craft, `4` for the Hoverboard, `5` for the Windsurf Hydro-Sail, and `6` to cycle speeder cameras (all 9 ground/water surfaces including Pelagia/Gaia `SWELL_GLSL` ocean swell waterline parity). Hold `Alt` with `4`/`5`/`6`/`O` during active Formation Flight School drills.
- **Dual-Bus Pure Flight & Dry Headset Acoustics (`src/audio/`):**
  - **Pure Flight Acoustics** by default (optional cosmic-disco score toggleable in **Hangar → Controls & Audio**), splitting wet 135 ms pressurized cabin reflections (`cabinBus`) from 100% dry in-earcup VHF radio, GPWS, stall horn, Master Caution, O₂-mask breathing synced to pilot respiratory phase, density-scaled orbital silence, and anti-G suit valve audio (`headsetBus`).

---

## Quick Start

```bash
npm ci
npm run dev
```

Use Node.js 24. Open `http://localhost:5173/` in a WebGL 2 browser. The game works without a proxy key.

For an offline copy, run `npm run build:portable` and open `dist/Laminar-79.html` in Chrome. This single file includes the game, local opponent model and licenses. It uses the browser's local storage when available. Treat a different file path or browser profile as a fresh save.

## Wingman Rescue: Velvet Shear

Velvet Shear (`VELVET-01`, **Laminar Wing**) has lost drive power above Orion. Choose **Missions → Formation Flight School → Sahara → Lift** to help them ride the rising air off your wingtip. Hold `D` for about a third of a second, release and watch the mirror. An independent pilot will try to stay with you.

Thirteen practice flights are open from the start. Earn the three cradle qualifications in the solo expedition below. With the 15 g cradle, return to Missions to fly the rescue from Aurelia and unlock the reverse route by bringing Velvet home. The [flight guide](docs/bring-chorus-home.md) covers the recorder dive, moving intercept, wake exchange and both routes across Gaia. Fly the full journey on the stock Sol-Drifter. Your regular solo campaign, 8-world expedition, and amphibious speeder free-ride remain available.

## First expedition

Choose **Missions → Launch from Aurelia**. Check **Craft & Upgrades → Flight Chart** for your next qualification. The starting Sol-Drifter can fly the whole circuit. Discoveries and qualifications save separately in this browser. You can explore any route with the original 7.5 g cradle.

At full power, climb above 1,200 m. Level off and fly 900 m north to advance or south to retrace the circuit (use `[` / `]` to lock across all 8 worlds). Turn east or west to break away. When the planet fills the view, lower the nose to cross. Descend below 850 m before turning back. Press `R` for the local survey bearing or passage instructions.

**Aurelia → Pelagia → Orion → Sahara → Calypso → Gaia → Vulcan → Borealis → Aurelia**

The flight uses regional coordinates and a visual handoff. Velocity, orientation, pilot condition and remaining support carry across. Restarting an expedition starts a new flight from Aurelia.

### Earn the next cradle

| Rating | Where | How to fly the line with default pitch |
| --- | --- | --- |
| 9 g | Aurelia | Bank with `A` or `D` and pull `S`. Release both as the wing loads. Tap `N` when the load falls and the boost cue appears. Climb through shear, then ease the nose down. |
| 12 g | Pelagia | Add power with `Shift`, hold `W` to the splash and release. Follow the channel for at least 45 m at least 4 m deep. Pull `S` at the vent, break the surface and ease off. |
| 15 g | Orion | Use `3` to track the moons. Steer or boost inside one close pass, skim the other within 18 seconds and leave the gravity well. |

Finish each line with level wings and a steady heading for about a second. Press `Y` in that region to retry while learning or to practice after qualifying. Practice keeps your earned rating. It gives no extra reward, and a retry keeps the pilot's exposure and remaining reserve.

The rating gives temporary protection from positive load. Watch gold hull load separate from cyan seat load on the scope. The forecast estimates the seat load after another half second at the same pull. Ease off to rebuild reserve. Sustained negative load can still overwhelm the pilot.

Changes made in the hangar during a flight apply on the next launch. Resume keeps your current craft and flight state. Test-Pilot Lab previews last until reload and leave your owned craft intact.

### Crossing the waterline

A neutral approach skips off the surface. Commit nose-down over deep water to enter. Once submerged, read depth from the surface and clearance from the bed. Look for fronds bending with the current. `T` and `G` adjust underwater trim. `B` centers it, and the craft restores your air trim on breach.

Compare [the hulls at crest and trough](docs/pelagia.md). On **Sol-Drifter**, tap `Space` to brake and lift with the flaps. On **Velvet Saucer**, slide across the current with `Q` and `E`, then use `Space` to direct the jets upward. **Stardust** needs more sink speed; release pitch early and use short boosts to reduce drag on the way out. **CHRONOS-X** compresses its bow cushion and trims its hydrofoil with `Space`.

### Optional Server-Side Jev System One Proxy
Copy `.env.example` to `.env` and set `TYPESAFE_API_KEY` (kept strictly server-side in Vite's proxy middleware, never exposed to the browser).

---

## Controls

| Input | Action |
|---|---|
| `W` / `S` | Pitch down / up |
| `A` / `D` | Roll left / right (`A-D-A` Wing-Rock Salute) |
| `Q` / `E` | Yaw left / right (T2: Coandă lateral slide) |
| `Shift` / `X` / `0` | Increase power / decrease power / idle. Releasing the lever holds power. |
| `N` / `Ctrl` / right mouse | Boost. A fresh load, release and ignition earn a turn exit. |
| `U` (Hold) | AGSM Anti-G Straining Maneuver Brace (+1.4 g threshold, uses stamina) |
| `` ` `` / Click Mirror | 6-o'clock Tail Check (live aft scope in Wingman Rescue or nearest bandit bearing) |
| `O` / `4` / `5` / `6` | Mount/Dismount (`O`), Hoverboard (`4`), Windsurf (`5`), Speeder Cam (`6`); during Formation Flight School, `4`–`9`/`O` drive yoke detents (`Alt+4/5/6/O` always control speeders & boarding) |
| `[` / `]` | Cycle orbital destination lock across all 8 worlds |
| `Y` | Retry the next qualification, active drill, or rescue leg |
| `T` / `G` / `B` | Pitch trim up / down / Auto-Trim (or click/scroll 3D Trim Wheel) |
| `Space` | Craft signature action (T1 Flaps, T2 Coandă Jets, T3 Vortex Ring, T4 Shock/Hydrofoil) or orbital RCS jets above 1,100 m with Velvet |
| `1` / `2` / `3` / `Tab` | Switch 3D CRT MFD mode (`AERO` / `NAV RADAR` / `ORBIT`, or click 3D CRT) |
| `R` | Request wingman bearing / orbital forecast, expedition bearing, or local flight advice (or click cockpit radio) |
| `Z` / `M` / Drag + `C` | Free-look head turn / recenter |
| `F` / `J` / `K` | Resonance lock / Magnus Harmonic Disc launch |
| `H` / `I` / `L` / `V` | Cycle flight law / toggle anti-ice / time-of-day lighting / Pure Flow mode |
| `F1` / `Esc` | Toggle laminated Pilot Kneeboard / Hangar |

---

## Scripts & Verification

```bash
npm test       # Includes stock qualification flight and both directions of the circuit
npm run build  # TypeScript type-check + Vite production bundle
```

## Contributing

Bug reports, flight-model corrections, accessibility improvements, and documentation are welcome. The [contributor guide](CONTRIBUTING.md) explains how to propose changes and run the checks. The project code is available under the [MIT license](LICENSE).
