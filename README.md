# LAMINAR // 79

A keyboard-first 3D first-person retro-disco UFO flight simulator built with **TypeScript**, **Three.js**, **Vite**, and a pure-TypeScript **120 Hz scientific fluid-mechanics and multi-body planetary gravity engine**.

---

## Highlights

- **120 Hz Pure-TypeScript Flight & Fluid Mechanics (`src/sim/`):**
  - Blade-element & Coandă radial aerodynamics, Goman–Khrabrov dynamic stall & Wagner unsteady lift lag, Wieselsberger ground effect, Venturi acceleration, ridge lift, thermal/geothermal updrafts, physical airframe icing degradation, and Magnus-force spinning Harmonic Discs.
  - **True zero-thrust active spool-down:** releasing `Shift` spools thrust to `0 N`, letting your craft glide or fall purely according to its size, shape, weight, and whichever planet or orbiting moon dominates locally.
  - **N-body planetary & lunar gravity:** execute Oberth periapsis slingshots around orbiting moons (`PHOBOS-54`, `MIRROR-I/II`, `CHRONOS-79`).
- **Five Open Scenic Hyper-Real Climate Worlds:**
  - **Aurelia-79** — Sweeping turquoise alpine glacial tarn amphitheater, jagged Matterhorn/Dolomite peaks, twin faceted Ice Sky-Arches, braided cataracts, and craggy granite geodesic observatories.
  - **Calypso-4** — Flooded emerald rainforest delta, sheer Roraima Tepuis with layered jungle canopies, vine-hung limestone Karst Sky-Bridge, braided cliff waterfalls, and flying macaw flocks.
  - **Pelagia-54** — Boundless sapphire Pacific swells, Bora-Bora turquoise coral lagoon, palm-fringed coral motu islets, surf-ringed Giant's Causeway basalt Sea-Arches, gliding manta shadows, steaming volcanic caldera, and a 1979 offshore oceanographic rig & Fresnel lighthouse.
  - **Sahara-Prime** — Boundless golden Erg sand sea, Navajo-red Monument Valley buttes, terracotta Desert Arch, scalloped rocky Artesian Oasis Cove with braided waterfalls & palms, Bonneville mirror salt playa, and a 64-heliostat solar mirror tower.
  - **Gaia-79** — Grand Multi-Biome Traverse sanctuary uniting all climates in one open world.
- **Interactive 3D Cockpit, Real-Depth Pilot Helmet & Collimated Optical HMD (`src/cockpit/`, `src/render/`):**
  - Three bespoke craft & interactive cockpits (**MK-I Sol-Drifter**, **Type-77 Velvet Saucer**, **Vortex-9 Stardust**) with articulated silver-lamé gloved 2-bone IK hands, live rear-view mirror, open-front Whiskey Compass, 10-lamp Master Caution CWP, 1979 VHF Radio Stack (`243.00 / 121.50`), and real-depth FOV-invariant 3D pilot helmet + pure collimated optical HMD (zero opaque floating HTML cards).
  - **3-Mode Tactical CRT MFD (`1` / `2` / `3` / `Tab` or click 3D CRT):**
    1. `1:AERO` — `CL-α` dynamic stall polar with `L/D MAX` glide diamond, icing-shifted `α_stall`, and 4.0-second terrain pull-up trajectory.
    2. `2:NAV RADAR` — 360° Doppler lift, landmark, gate, and rival scope.
    3. `3:ORBIT` — Gravitational potential and Oberth periapsis slingshot planner.
  - **Raycast-clickable 3D cockpit controls:** click the VHF radio (or press `R`) for live Chorus tactical lift & arch vectors, click CWP pods for a 10-channel BITE test, click/scroll the Trim Wheel, toggle hands-free Cruise Throttle or Split Flaps, or click the Rear-View Mirror for a 6-o'clock tail check.
- **Dual-Bus Pure Flight & Dry Headset Acoustics (`src/audio/`):**
  - **Pure Flight Acoustics** by default (optional cosmic-disco score toggleable in **Hangar → Controls & Audio**), splitting wet 135 ms pressurized cabin reflections (`cabinBus`) from 100% dry in-earcup VHF radio, GPWS, stall horn, Master Caution, O₂-mask breathing, and anti-G suit valve audio (`headsetBus`).

---

## Quick Start

```bash
npm install
npm run dev
```

Open `http://localhost:5173/` in your browser.

### Optional Server-Side Jev System One Proxy
Copy `.env.example` to `.env` and set `TYPESAFE_API_KEY` (kept strictly server-side in Vite's proxy middleware, never exposed to the browser).

---

## Controls

| Input | Action |
|---|---|
| `W` / `S` | Pitch down / up |
| `A` / `D` | Roll left / right (`A-D-A` Wing-Rock Salute) |
| `Q` / `E` | Yaw left / right |
| `Hold Shift` | Apply thrust (release = `0 N` active spool-down glide) |
| `T` / `G` / `B` | Pitch trim down / up / Auto-Trim (or click/scroll 3D Trim Wheel) |
| `Space` | Split flaps / airbrake (or click 3D Flap Lever) |
| `1` / `2` / `3` / `Tab` | Switch 3D CRT MFD mode (`AERO` / `NAV RADAR` / `ORBIT`, or click 3D CRT) |
| `R` | Request live Chorus VHF Tactical Lift & Arch Vector (or click 3D VHF Radio) |
| `Z` / `M` / Drag + `C` | Free-look head turn / recenter |
| `F` / `J` / `K` | Resonance lock / Magnus Harmonic Disc launch |
| `H` / `V` | SAS toggle / Pure Flow mode |
| `F1` / `Esc` | Toggle laminated Pilot Kneeboard / Hangar |

---

## Scripts & Verification

```bash
npm test       # Runs Vitest suite (physics + hyper-realism verification)
npm run build  # TypeScript type-check + Vite production bundle
```

## Contributing

Bug reports, flight-model corrections, accessibility improvements, and documentation are welcome. The [contributor guide](CONTRIBUTING.md) explains how to propose changes and run the checks. The project code is available under the [MIT license](LICENSE).
