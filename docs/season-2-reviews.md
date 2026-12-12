# Bring Chorus Home · review ledger

[Integration #22](https://github.com/j-emitch/laminar-79/pull/22) · Draft. All grades are independent agent evaluations. Human trials have not run. A loop counts after a substantive committed change, a flown test and a fresh independent review. A pending mark means there is no supported grade yet.

| Domain | Revision | Loops | Reviewer | Prior | Current | Evidence and next question | PR | Integration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Energy | 32b2a68 | 2 | E2 | 8.20 | 8.70 | Add exit coaching and quiet-axis checks, expire scores and exercise Saharan gravity. | [26](https://github.com/j-emitch/laminar-79/pull/26) | Separate |
| Ocean | b42186b | 3 | Deep3 | 8.40 | 9.00 | Time the surf prompts around real contact. Keep pressure visible during steering and immersion. | [28](https://github.com/j-emitch/laminar-79/pull/28) | Separate |
| Orbit | aa99558 | 3 | R3 | 9.50 | 8.00 | Restore live R and flight-path cues with cockpit. Stabilize reentry and teach offset intercepts. | [24](https://github.com/j-emitch/laminar-79/pull/24) | Separate |
| Pilots | 863e714 | 3 | P3 | 8.92 | 9.60 | Protect spacing on high approaches, clarify drive cooling and show reverse lift. | [23](https://github.com/j-emitch/laminar-79/pull/23) | Separate |
| Cockpit | 0ad5672 | 2 | C2 | 7.70 | 8.90 | Fix polar reports, legibility, timing and guidance priority. | [25](https://github.com/j-emitch/laminar-79/pull/25) | Separate |
| Expedition | 70c3080 | 3 | X3 | 8.60 | 9.20 | Use actual transfer readiness, show relevant replay traces and remove repeated coast call. | [27](https://github.com/j-emitch/laminar-79/pull/27) | Separate |

## Independent flight evidence

- **Energy · E1 · dba646f · 8.20** (3.10 + 2.35 + 1.90 + 0.85). Two idle crossings gained 99.74 J/kg after losses. With only vertical flow the gain was 126.03 J/kg. Horizontal flow alone lost 334.49 J/kg. Timing advice arrived late and remained stale on a miss.
- **Energy · E2 · 32b2a68 · 8.70** (3.80 + 2.10 + 1.90 + 0.90). 87cc826 gave +539/+110 J/kg in Chromium. Independent horizontal-only 480 Hz awards gave +536/+88 for Sol and Stardust against −639/−475 in still air. One-tick boost invalidated. Rudder held through exit still earned credit. A 7.79° miss showed no heading correction.
- **Ocean · Deep1 · 6e8852a · 9.60** (4.00 + 2.90 + 1.70 + 1.00). Changed phase and offset recovered on three hulls. Neutral contact shifted from tick 41 to 119–120. Stardust recovered outside the 47 m plume at 54.5 m, and the surface reference jumped at 30 m.
- **Ocean · Deep2 · 4512ad2 · 8.40** (3.60 + 2.40 + 1.50 + 0.90). On 58c4137 a 4.09 s delay moved wave contact from tick 36 to 86 for all three hulls, 79 both ways at baseline. All six recovered. A Stardust pull earned 16 support ticks then descended for 88 ticks and still earned a stamp 108 m from the vent. Ground effect used 6.72 m at 2.80 m clearance.
- **Ocean · Deep3 · b42186b · 9.00** (3.75 + 2.25 + 2.00 + 1.00). At 08a2d49 identical crest and trough flights gave +25.76/+0.83 m/s vertical on Sol, +23.65/+2.12 on Velvet and +23.83/−0.37 on Stardust. All three recovered and all five shortcut controls failed. Obeying a spurious terrain warning prevented surf contact for all three.
- **Orbit · R1 · 381779e · 7.60** (3.35 + 2.25 + 1.20 + 0.80). Matched for 600 ticks and descended below 840 m with zero relative pose error. A 30.85 m/s Pelagia arrival stranded a 22.85 m/s target below minimum speed. A three-second frame gap preserved 4.75 s of hold. The sky masked the contact and the lunar fields missed the intercept.
- **Orbit · R2 · 6fbf9bf · 9.50** (4.00 + 2.80 + 1.90 + 0.80). At 3c8167d the cockpit bearing hid Lyra’s forecast. Two brake taps in jets cut main drive. A 28 m/s flyby missed by 0.033 m, then recovered. A 20.25 m pass produced −17.07 m/s lateral impulse without assist. Three craft crossed.
- **Orbit · R3 · aa99558 · 8.00** (4.00 + 2.00 + 2.00 + 0.00). At ca83389 yawing 111° preserved horizontal velocity, the 40 m forecast gave 39.906 m, and a 40 m/s flyby at 0.13 m failed. Paired reentry preserved relative pose to within 3×10⁻¹³ m. R showed only bearing, the marker centered behind the craft and Lyra indicated pull outside its field.
- **Pilots · P1 · a8456ad · 6.50** (3.00 + 1.75 + 1.25 + 0.50). Matched 74 m/s follower inputs yielded 7.21 and 5.73 J/kg more than solo after thrust and gravity. A long bank hit the core. Hands off earned credit at tick index 3690. Repeated salutes farmed unused rapport. First-world radio treated a missing contact as lost.
- **Pilots · P2 · cc417b9 · 8.92** (3.55 + 2.74 + 1.67 + 0.96). At 3c8167d, 74 m/s with offsets ±10.2 m produced +7.27/+7.21 J/kg against zero solo and −23.98 in the center. A 166.6 m gap closed to 36.0 m. Removing filaments barely affected strain. A late Shift and X flick earned exchange despite increasing relative speed from 0.867 to 1.554 m/s.
- **Pilots · P3 · 863e714 · 9.60** (3.90 + 2.80 + 2.00 + 0.90). At b7ffb42 with 35% strain, measured upwash cut thrust work from 888 to 844 J/kg, strain from .376 to .338 and peak gap from 152 to 107 m. Two-sided offsets gained 2.20–16.73 J/kg at 71–83 m/s. A powered handoff reduced 11.58 to 1.25 m/s. A high thermal approach missed and reached 183 m.
- **Cockpit · C1 · b279a02 · 7.70** (3.40 + 2.10 + 1.50 + 0.70). Muted Pure Flow recoveries at 720p and inverted 1080p closed to 1.64 and 1.41 m/s relative speed. A tail report frozen at tick 122 still showed 1 m low at tick 330 instead of 12 m. Radio replaced geometry, and strain feedback remained incomplete.
- **Cockpit · C2 · 0ad5672 · 8.90** (3.60 + 2.60 + 1.90 + 0.80). On d3b4006 muted inverted 1080p and 720p, −3.91 g EASE PUSH gave way to STICK FREE on release. Grip relaxed from 0.997 to zero in G-LOC, then LEVEL WINGS at 81% effort. The right lamp agreed with +2.44 W/kg. The polar page dropped R, and 4.9667 s showed 5.0 before capture.
- **Expedition · X1 · 411e9ef · 4.50** (1.25 + 1.00 + 2.00 + 0.25). Keyboard replay earned 15 g and the tape scrubbed 96 samples. Reverse departure and follow succeeded unattended. The isolated branch lacked the physical observers and paired transfers.
- **Expedition · X2 · bf99964 · 8.60** (3.80 + 2.30 + 1.80 + 0.70). At 5646f83 stock Chromium flew 13/13 from a legacy 15 g chart with reloads. Reverse flew 13/13 in simulation. Both Gaia routes worked. Missed orbit, separation and solo finish failed. The reverse Calypso instruction surrendered the lead at 310, two saves erased tape history and story captions went missing.
- **Expedition · X3 · 70c3080 · 9.20** (4.00 + 2.20 + 2.00 + 1.00). At 0c2a51a FlightKeys completed all 26 stock milestones with v1 reloads, 14 recordings and three openings. Breaking a 4.4 s hold and retrying a missed dip preserved real effort. Hull 35 forced the coast. Prompts conflicted with paired passage for 504 and 748 ticks. Reserve traces were flat.

## Baseline and early flights

- 092cb2a matches the Season I merge. All 465 tests and the portable build passed.
- b323204 added two formation checks. All 467 tests and the portable build passed. A Chromium replay with timed keyboard events at 120 Hz earned ridge, breach and binary in 9,482 ticks on a fresh stock chart. The long replay skipped WebGL draws. A separate cockpit check rendered actual frames. The portable HTML was served from memory offline. Direct file navigation was unavailable in the managed browser.
- An exploratory Sahara run with the new wake receipt on the pilot development branch earned 2.72 J/kg over 207 consecutive ticks by tick 425 after a 45-tick right input. In a timing sweep, 25, 38, 43, 47, 55 and 70 ticks succeeded. Hands off, 42 ticks left and 90 ticks right failed. The last crossed a turbulent core. These are early observations, not graded results.

## Linked flight checks

These checks use detached builds. Each links a specific set of component revisions for testing before any component merge.

- **ca83389** completed both stock routes in offline Chromium. A fresh local chart earned all three cradle qualifications before the rescue. The replay sent timed keyboard events, reloaded the page at each of 26 checkpoints and reported zero page errors. WebGL ran for the final capture. The closing gap was 40 m at both salutes. The build predates the later cockpit, archive and advanced practice changes.
- **a4ed359** ran a regression using 26 newly initialized worlds, real fixed-step controls, v1 save and load, and actual flight across each world boundary. Only the starting 15 g chart was prequalified. It passed strict TypeScript and Vitest. **0cc4701** reran the control script successfully with the updated archive, thermal, swell and cockpit changes.
- **0c2a51a** produced an offline development HTML of 1,863,446 bytes. On an alternating CPU timing probe against 092cb2a the solo end states matched exactly in position, velocity and harmony outside Pelagia. The moving surface changed the Pelagia trajectory. The busy shared machine produced wide timing variance. Separate six-point wave sampling over 4,850 instants took a median 6 microseconds per group before and 2 after exact-time vertex reuse at 18708ef with identical sums. No rendered frame-rate claim follows from these CPU timings.
- The GitHub publication and build jobs passed on [301b7e4](https://github.com/j-emitch/laminar-79/actions/runs/48914341957). The jobs cover the integration foundation and ledger only.

## Release gates

Keep each component separate through its own reviews. Audit blind review evidence against the exact code, rerun all six reviews on one combined commit and retain the full grade histories. The flight rubric in [flight-mastery.md](flight-mastery.md) applies. Preserve the source and offline build, CI and publication results, main equivalence, pilot guide and open human trials.
