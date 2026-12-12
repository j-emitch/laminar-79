# Bring Chorus Home

Season II builds on the six-world expedition from 092cb2a. Test Sahara first.
Keep the regular expedition, qualifications, encounters and saved chart independent.
In Missions, choose a practice world. The 15 g restriction applies only to the rescue.

## Shared flight contract

Only the player carries a ChorusFlight on flight.chorus. A real second AircraftState
with id CHORUS flies in the same sim. It is visible to the renderer and excluded from
enemy AI, targeting and combat credit. The player and Velvet each have independent
controls, support, physiology, heat and boost. Never move a pilot by setting pose or
velocity after launch, except a common coordinate change on a world boundary.

Read both previous poses before stepping either craft in chorusInputs. Advance sim.step
once per 1/120 s. In chorusStep measure relative geometry then sample energy, recorder,
rendezvous, companion and finally expedition milestones, in that order. Keep presentation
read-only. Use SI units. Positive closing means approaching, positive right means
starboard. A joint crossing preserves relative pose and resets local attempts.
A pause preserves the attempt. Omitted time cannot count as continuous evidence.

| Owner | Files and shared anchors |
| --- | --- |
| Energy | flightEnergy, flowField, energy accounting in engine, Energy observation in chorus.ts. Signed leader work and powered impulse. |
| Ocean | depths, waves, submerged scenery, water forces and water portion of renderer, Ocean observation. |
| Orbital | passage, expedition transfer, vacuum controls and Orion spawn, Orbital observation. |
| Pilots | chorusInputs for Velvet, wingSpawn outside Orion, Pilot observation, companion control and constraints. |
| Cockpit | cockpit, audio, presentation, mirror and instrumentation. Read flight.chorus. |
| Expedition | chorusBoard, dossier, rescue launch and save hooks, Expedition observation. |
| Integration | Shared step and frame boundaries, solo isolation, cross-system checks and release verification. |

Require signed work and matched controls, including no leader, both sides, and a core
miss. A filtered positive wake indication alone cannot prove assistance. Use the
four-part review rubric in flight-mastery.md. Reviewers fly a changed line, a success,
a failure, an exploit and a cross-system case. Verify visual claims in the browser.
Record human observations separately.
