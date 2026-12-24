# LAMINAR // 79

Keyboard-first, first-person retro UFO flight. TypeScript strict, Vite, Three.js, Vitest, a 120 Hz simulation. Node 24, npm ci, npm test, npm run build. The game works without network credentials. Keep the public MIT repository free of logs and personal data.

## Wingman Rescue: Velvet Shear (Laminar Wing)

This unified branch integrates the 11-round Hill Climb (8 worlds at `REGION_RADIUS = 6400`, 4 bespoke craft including `CHRONOS-X`, 3D embodied pilot, amphibious Hoverboard & Windsurf Hydro-Sail speeders across all 9 ground/water surfaces, and signature per-craft cockpit finishes) with Season II (**Wingman Rescue: Velvet Shear** / **Formation Flight School**, PR #22) and local-gravity ocean swell / wetted-hull contact physics (PR #34). Start with the [flight guide](docs/bring-chorus-home.md), [shared simulation contract](docs/chorus.md) and [independent review history](docs/season-2-reviews.md).

## Recent Decisions

- 2026-12-23 — Reconcile **Laminar Wing** naming (**Wingman Rescue: Velvet Shear**, **Formation Flight School**, `VELVET-01` callsign; preserving internal `dossier.chorus` / `CHORUS = 'chorus-01'` save compatibility), keep `U` for AGSM Anti-G Brace with `` ` `` (`Backquote`) / Mirror click for 6-o'clock tail checks, scope `4–9`/`O` metered yoke detents to active Formation Flight School drills (`Alt+4/5/6/O` always control speeders & boarding), align `sampleWaterSurface` on Pelagia/Gaia with `swell.ts` `surfaceAt()`, re-anchor Stardust `t3SculptorAnchor` to raised `PILLAR`, and give each of the 4 craft its own signature cockpit material finish while keeping `roughness = 1` on `roughnessMap` meshes.

- 2026-12-12 — Keep the solo circuit and v1 dossier. Gate the joint expedition at 15 g while keeping practice open. A formation uses two independently integrated craft. Each crossing must carry both flight states. Run the full suite including the 26-leg stock journey and build a self-contained HTML with `npm run build:portable`.

- 2026-12-11 — Earn stronger inertial support through complete maneuvers. Keep hull forces, pilot exposure and local gravity distinct. Preserve a continuous expedition across air, water and steerable interplanetary passages alongside individual sorties.
