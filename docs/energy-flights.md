# Fly the glacier wave

Open Missions, then choose **Aurelia · Soar**. At launch, press **0** to spool down. Let the lever and turbine reach idle. The launch line approaches a standing wave in the 245 m shear layer. A west or east detour reduces its strength. The upper flow blows against a northbound pilot, the lower flow runs toward the north.

On Sol-Drifter, pull briefly into the first lift, release and let the nose rise. As the updraft turns to sink, ease forward for about a third of a second. Release. Watch the sink arrest in the next rising branch. Keep your heading and return to the entry height. Press **R** to check progress. The final number is signed atmospheric work after aerodynamic losses in J/kg. Thrust, orbital assistance and surface impulses invalidate the line.

## Reproducible flight cards

From the launch tick, with stock equipment, the intervals below are zero-based at 120 Hz and include both endpoints. Cut power at tick 0. Other inputs remain neutral. The default pull key is S, push is W. Invert pitch to swap them.

| Craft | Pull ticks | Push ticks | Change |
| --- | --- | --- | --- |
| Sol-Drifter | 410–444 | 645–686 | Initial line |
| Sol-Drifter | 410–444 | 645–685 | Launch 18 m east |
| Stardust | 410–420 | 609–628 | Faster pitch response |

Run `npm test -- --maxWorkers=1 tests/soaring.test.ts tests/foreignWake.test.ts tests/flightEnergy.test.ts`. Compare kinetic change from measured world velocity against independently summed gravity and wind work. Repeat with the same inputs in still billow conditions, without control input and with a one-tick boost at tick 580. Inspect the signed sum of foreign wingtip induction on either flank and on the centreline. Recheck with an aged self-wake, a ring and in vacuum.

The wave is a prescribed spatial flow derived from a streamfunction. Forces still come from the craft's aerodynamic model. Accounting uses the centre wind sample for force attribution, so it approximates the spatial differences over the Sol-Drifter's individual strips. The total translational work balance uses the applied force. The steering examples are deterministic agent flights. Human timing trials are open.
