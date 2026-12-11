# Mastery of Flight

**Build brief · December 11, 2026 · baseline 54f4195 · six parallel climbs**

The pilot should be able to recognize a force, use it and leave it cleanly. The silver glove tightens as the airframe loads. A second, quieter vibration tells the pilot how much force reaches the seat. When the pilot releases the turn into rising air, the two traces on the cockpit scope meet again. The best completed pass leaves a faint trace to fly against next time. The goal is to fly that line by sight, sound and touch with the helmet overlay off.

## The first journey

Launch an expedition from Aurelia in the stock Sol-Drifter. Watch a plume bend over the ridge. Bank, load the wing, ease off, ignite boost and climb across the shear. Let the craft settle. That earns the 9 g inertial cradle. Steer toward the departing arc by Vesper. The clouds fall away and the destination grows ahead. Roll out before commitment to turn back, or carry the exit into Pelagia's thinner gravity.

Read the swell, ease the nose down, slip below the surface and follow a luminous current through a submerged passage. Pitch up into the vent plume. As droplets stream off the canopy, recover on a controlled heading to earn 12 g. Follow the orbital trace toward Orion. Pass Castor and Pollux in one chain and recover to earn short bursts near 15 g. The same current that guided the underwater passage should teach a transferable lesson about aiming a gravity exit.

| World | Existing encounter key | Unique line to discover |
| --- | --- | --- |
| Aurelia | calibration | Glacial mist reveals the lifting flank of the ridge. Carry a timed exit through shear. |
| Pelagia | twin_mirrors | An illuminated submerged passage leads from open water to a thermal breach and Mirror-I. |
| Orion / Roche | roche_slingshot | Find the saddle between moving moons, then turn two glancing passes into one directed exit. |
| Sahara | grand_harmonic | Read a moving dust column and ride the thermal into a high-gravity reversal above the salt flat. |
| Calypso | velvet_shear | Slide through the waterfall outflow below a karst bridge and recover into the delta. |
| Gaia | free_flight | Carry one continuous line from alpine air through the forest into an ocean approach. |

Connect these regions in this order, in both directions, including Gaia back to Aurelia. No license, purchased craft, boss victory or hidden key may strand the player. Give every world a discoverable location, a useful route clue and a reason to revisit. Extend the flyable volume through atmospheres, steerable space and navigable depths. Use local coordinates per region with a masked scene handoff. A menu selection, static loading animation or automatic arrival alone does not qualify. Keep individual sorties available.

## Progress and instrumentation

The cradle is fictional technology. The hull can exceed the current rating. Earned protection changes what reaches the pilot for a limited time. Retain negative loads, exhaustion, blackout, recovery, airframe noise and consequences of bad technique. Never substitute gravity magnitude or a bonus multiplier for measured acceleration. Use standard g for loads, metres for depth and clearance, seconds for durations. Exposure to positive load draws reserve. Unloaded flight recovers it. Changing craft, crossing a world boundary or repeatedly tapping boost must not reset a depleted reserve mid-run.

A complete line needs an entry, a deliberate maneuver, a force interaction and a stable exit. Require a conscious, controlled recovery after the last event. Impacts and blackouts invalidate the attempt. Separate forgiving navigation, chart discoveries and earned ratings. Record first-time discoveries independently. Award ordered qualifications only at the previous rating. Repeating an old qualification never stacks rewards. Show progress and the next cue in the cockpit and hangar, including zero progress. Keep the existing save key, opt-in music, Pure Flow, keyboard controls and accessibility. Let a pilot with muted audio find the same timing through hands, needles and lights.

## Parallel work and review

Each branch starts from the same foundation and must build alone. Place most new behavior in focused modules. Keep shared-file edits to the anchors below. Keep shared types and flight state in src/sim/flightMastery.ts stable. Read the state through flightOf(player). The producer updates its own fields per physics tick. Consumers do not write other producers' fields. Avoid new global managers and fabricated production telemetry. Use test fixtures for sibling outputs until integration.

| Branch under feat/ | Scope and handoff |
| --- | --- |
| mastery-loads | Physics, energy receipts, measured hull versus pilot exposure and finite support. Own engine.ts trim, physiology input and normal acceleration, pilotPhysiology.ts, flight telemetry. |
| mastery-worlds | World-specific airflow cues, distant flight, discovery, transit and safe world swaps. Own expedition entry in the mission tab, world loading and boundary check, engine.ts upper ceiling and worldRenderer.ts environment lifecycle. |
| mastery-input | Substep key events, load and release detection, momentum and skilled exits. Own controlLaw.ts, propulsion.ts, main.ts input handling and sampling. |
| mastery-progression | Ordered qualification recognition, player save, retry, coaching sequence and hangar progress. Own dossier.ts, main.ts after each step and hangar progress, encounter lesson definitions. |
| mastery-cockpit | Scope, seat, hands, head, headset, instrument warnings and a single priority for instructions. Own cockpit, audio, helmet, radio presentation and timing. |
| mastery-depths | Craft identity, underwater physics, seafloor, optics, control and breach. Own engine.ts water contact and fluid force contribution, aero.ts, craft catalog and dedicated underwater scenery. |

The shared signal object is live per craft. Airframe g stays on aero.gLoad, seat g drives physiology. Read momentary successes on the fixed step. Pass sustained cues or counters to the renderer. The world owner preserves the complete mastery state through a handoff, resets local medium, stale objectives and in-progress maneuvers, and carries signed load reserve and validated progress. Never copy gravity, terrain, targets or radar tracks from another region. Save changes outside the hot loop. The integration owner resolves shared anchors, verifies real producers against consumers and runs the full journey.

### Regression cases

- On seed 1979 with stock Sol-Drifter, automatic trim and persistent throttle, Gate 01 clears hands-off at 3.40 seconds. D on zero-based ticks 420–473 clears Gate 02 at 1.14 g. Keep the welcome but neither action earns a qualification.
- From a fresh spawn, hold S and D. Hold boost for 12 ticks starting at ticks 53, 83 and 113. The baseline awards a full chain. Require a fresh load and unload per rewarded turn. Early and late boosts still give ordinary thrust.
- The baseline water test checks a neutral skip from 1.4 m above the surface. Preserve it. Require a deliberate descent and enough depth to dive. Use seabed clearance below water and prevent repeated splash events.
- At 1280 by 720 Gate 02 asks for a carve while the radio suggests a salute. Keep one actionable cue. Check 1920 by 1080, overlay off, audio off, and a hazard during coaching.
- The previous 12 g reporting ceiling, 14 g physiology clamp, water bounce and 1,100 m altitude cap are implementation limits. Prove the new range using flown inputs. Freeze the state before and after a transfer to catch refills or resets.

## Review flights

Each thread owns its review loop. Start from the latest shared candidate, fly a target line, miss it deliberately and try a shortcut. Turn the weakest reproducible case into a regression test and fix it. Commit each fix. After **every** loop, recruit a fresh independent grader who did not write the change. Give the grader the revision, objective and baseline without an author's grade or the previous result. Require a new flight under changed conditions and an attempt to break the result. Record the revision, component scores, evidence behind each deduction and the next specific improvement.

Two loops per climb are the minimum. Continue for as many loops as it takes to reach 9.85/10 independently. An ungraded result, a blocking regression or a score below target returns to the same thread. No averaging between climbs, rounding up, or repeated grading of unchanged work in search of a higher score. Regrade each climb on the same combined revision before the release decision.

The integration owner checks the reviews and source types, repeats the shared journeys, and audits the combined game independently. Keep separate reviews for the six areas and use the combined pull request for the single merge to main.

| Climb | A flight for the reviewer | A failure to look for |
| --- | --- | --- |
| Physics | Compare hull and seat through a loaded turn, a skip and a transfer. | Retry on the tick after a hard pull. Check for free reserve or erased exposure. |
| Worlds | Take a route, abort, return and find a survey mark from a different approach. | Try entering on a shallow heading after a long diversion. Check for a sudden stop or a repeat reward. |
| Controls | Earn an exit to each side, with pitch and roll released in a different order. | Hold roll, spam ignition or try a depleted capacitor. A cue must correspond to a usable action. |
| Progression | Fly the three lines in order, reload, then inspect the chart. | Retry after the first moon. A previous pass must never count toward the new chain. |
| Cockpit | Recover with the overlay off and then with audio muted. Reverse pitch for the next run. | Call the radio during a warning. Read the actual control direction and check the hands and instruments. |
| Depths | Try a neutral skip, deliberate dive and controlled exit in each craft. | Release just before contact and try a shallow inlet. Compare surface, depth and bed readings. |

### Pilot trials

Use a separate browser profile for each fresh save. Keep the original player profile intact. Give pilots the objective, normal hangar and in-game instructions. Keep the test input timings hidden. Alternate starting sides and craft order. Record only anonymous counts, the build revision and short observations.

- Five new pilots try a controlled exit up to three times. Count those who recover without impact or blackout, then those who transfer the skill to a mirrored line.
- Five experienced pilots try the craft in shuffled order without seeing the selection or labels. Ask them to identify the craft and call the moment to unload before seeing the traces. Repeat with sound muted or the helmet overlay disabled.
- Record the first unreadable cue, misleading instrument or unexpected impulse for each affected climb. Keep unobserved items open. Record human outcomes separately from the independent expert grades.

### Independent 9.85 / 10 standard

Score each climb separately on the candidate under review. The grader must inspect actual flight evidence and independently exercise its behavior. The final combined candidate also needs the full suite, strict build, real browser flights and evidence on the integrated route. Leave a grade pending for any component lacking evidence. Human recognition trials remain a separate measurement. Never infer human results from tests or expert judgments.

| Component | Points | Evidence |
| --- | ---: | --- |
| Flight result | 4 | Reproducible goal, changed conditions, controlled exit and a distinct benefit for the pilot |
| Flight feel and repeatability | 3 | Expert review of response timing, clarity, recovery and transfer to a different line or craft. Verify visible or audible cues in a running build where relevant. |
| Regressions and edge cases | 2 | Denied shortcuts and near misses, preserved saves and supported controls |
| Integration | 1 | Independent verification on the same combined build across flight boundaries |

The minimum trial outcomes are four of five first-time pilots recovering in three tries, three transferring to a mirrored line and four of five experienced pilots recognizing the craft and unload cues blind. Record those counts independently of the score. A trial about turning cannot establish that pilots can read a submerged reef. Collect observations for each distinct climb.

Keep commits small. Review and combine on feat/flight-mastery first. Run CI against main through the integration pull request. Preserve existing progress and keep individual changes reversible. Keep credentials, local paths, user data and session exports out of Git.
