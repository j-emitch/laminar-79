# Pelagia flight notes

Choose Pelagia in Missions to practice the recorder run. For a first look
at the waves, try Crest and Trough with your hands off the controls. The
two approaches start half a swell cycle apart. Read the waterline and
vertical speed at the first touch. Sol can snap the flaps on a late Space
tap. With Velvet, try Q or E to slide across the moving face. The
intercept changes as you steer. A Trough launch can reach a rising face,
and a Crest launch can meet a soft one. The signed speed beside CREST
predicts how quickly the waterline will rise along your track.

## Follow the current

Push the nose down with Shift held until the hull enters. Ease off on
the release cue. In persistent throttle mode, releasing Shift holds the
power you have set. Follow the submerged line north. At the buoy, aim for
14 m depth with less than 65 m/s of speed relative to the water. Let the
coupling settle before you pull. Watch for the vent cue and pull up in
the rising current. The recorder is safe once you have surfaced, cleared
the water and held a steady exit.

## Take the offshore line

Choose Offshore · Recorder to start over the open sea. Wait for the dive
cue before pushing the stick. The same face that throws a clean hull into
the air lets a committed bow cut through. Follow the beacon bearing for
roughly 550 m under the swell. Watch depth, seabed clearance and lateral
drift. If you overshoot the vent while submerged, keep the recorder
coupled and turn toward the displayed compass heading to try again.

## Try a second run

Repeat the same pull with one of these optional inputs. Practice records
your velocity at the first clear frame. Read the result once you settle.

| Hull | Input as the current lifts you | What to watch |
| --- | --- | --- |
| Sol-Drifter | Open the flaps with Space, then release at the retract cue. | A stronger rise trades away forward speed. |
| Velvet Saucer | Hold Q or E with Space under power. Center the jets and ease off the pull together. | Read left or right slide speed. A steep exit may need a brief nose-down correction. |
| Stardust | Press N and Space together. Release the pull, N and Space when the ring load appears. | Read peak hull load, then exit rise speed. Try the same burn with Space delayed. |

Stardust's boost spends charge and opens a ventilated path through the
water. Holding Space brings the rim into the rising jet. It turns the
local flow and adds drag and pitch load. Without a rising current the rim
gets no such lift. A late catch can still load the hull hard and leaves
less time to redirect momentum.

In the stock 200 ms reaction test in `tests/recorder.test.ts`, the same
boost pulse spends about 13% charge. Boost alone exits at 29.5 m/s up
with 5.2 g peak hull load. Catching the jet with the full pulse gives
31.7 m/s up at 7.3 g. Delaying Space by 300 ms gives 30.1 m/s up at
7.7 g. These are simulated examples. Your line, the tide and your timing
will change the result.
