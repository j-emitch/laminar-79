# Bring Chorus Home · review ledger

[Integration #22](https://github.com/j-emitch/laminar-79/pull/22) · Draft. All grades are independent agent evaluations. Human trials have not run. A loop counts after a substantive committed change, a flown test and a fresh independent review. A pending mark means there is no supported grade yet.

| Domain | Revision | Loops | Reviewer | Prior | Current | Evidence and next question | PR | Integration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Energy | b382335 | 0 | Pending | — | — | Signed wake and powered impulse. Verify unpowered double crossing. | — | Separate |
| Ocean | 86f9b22 | 0 | Pending | — | — | Displaced triangles. Verify crest timing and qualifying dives. | — | Separate |
| Orbit | 381779e | 0 | R1 | — | — | Verify five-second hold, moving wells and paired abort. | [24](https://github.com/j-emitch/laminar-79/pull/24) | Separate |
| Pilots | a8456ad | 0 | P1 | — | — | Verify signed work with identical follower inputs and lead exchange. | [23](https://github.com/j-emitch/laminar-79/pull/23) | Separate |
| Cockpit | b279a02 | 0 | C1 | — | — | Check mirror, closure and recovery timing without sound or overlay. | [25](https://github.com/j-emitch/laminar-79/pull/25) | Separate |
| Expedition | c2b3db3 | 0 | Pending | — | — | Validate both directions, reload and denial of solo credit. | — | Separate |

## Baseline and early flights

- 092cb2a matches the Season I merge. All 465 tests and the portable build passed.
- b323204 added two formation checks. All 467 tests and the portable build passed. A Chromium replay with timed keyboard events at 120 Hz earned ridge, breach and binary in 9,482 ticks on a fresh stock chart. The long replay skipped WebGL draws. A separate cockpit check rendered actual frames. The portable HTML was served from memory offline. Direct file navigation was unavailable in the managed browser.
- An exploratory Sahara run with the new wake receipt on the pilot development branch earned 2.72 J/kg over 207 consecutive ticks by tick 425 after a 45-tick right input. In a timing sweep, 25, 38, 43, 47, 55 and 70 ticks succeeded. Hands off, 42 ticks left and 90 ticks right failed. The last crossed a turbulent core. These are early observations, not graded results.

## Release gates

Keep each component separate through its own reviews. Audit blind review evidence against the exact code, rerun all six reviews on one combined commit and retain the full grade histories. The flight rubric in [flight-mastery.md](flight-mastery.md) applies. Preserve the source and offline build, CI and publication results, main equivalence, pilot guide and open human trials.
