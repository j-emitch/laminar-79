# Pelagia flight notes

Choose Pelagia in Missions to practice the recorder run. For a first look
at the waves, try **Crest** and **Trough** with your hands off the
controls. Pelagia’s low gravity stretches the dominant wave period to
10.83 seconds. These launches start half a cycle apart, about 5.42 seconds.
A change of course or speed can put you on a different face of the wave.

The keel marks first contact. The wave pushes against a wider patch of
hull, so a slight change in pitch moves the load across the crest.
Try pulling briefly on Sol before the flap cue, then repeat a little
longer. Compare the upward speeds on the panel after each skip.

Read the predicted waterline motion along your track before contact.
On Sol, **RISING +11M/S · WAIT** means the surface ahead will rise at
about 11 m/s as you cross it. Wait for **TAP SPACE** to snap the flaps
and trade forward speed for a higher skip. Keep the flaps in for a
**SOFT FACE** (level to 3 m/s upward) or **FALLING** water.
On **SHORT RISE · NO FLAPS**, hold your line. The flaps can delay
contact just enough to miss the steepest part of the wave. Even if
the water is still rising, a softer push can leave you lower. With
Velvet, try Q or E to slide across the moving face.

At contact, **SEA** gives the height above or below mean sea level,
followed by your vertical speed. A wave can be 4 m high and already
falling under you. A rising face below sea level can throw you higher.

On quick successive skips, read the first waterline and vertical speed,
then compare the signed speeds marked **#1** and **#2**. If you skip again
the first speed stays as your reference. The panel returns to the latest
waterline and speed. Two seconds without a new splash starts a fresh
comparison on the next skip.

## Follow the current

Push the nose down with Shift held. Ease off both controls at the
release cue. Stardust can skip once before the bow cuts through.
If the dive cue stays up, keep pressing through the skip. Watch the
sink rate after entry. On **TAP UP**, try a brief pull of about 0.15 s
to arrest a steep descent. In persistent throttle mode, releasing Shift
holds the power you have set. Follow the submerged line north. At the buoy, aim for
14 m depth with less than 65 m/s of speed relative to the water. Let the
coupling settle before you pull. Watch for the vent cue and pull up in
the rising current. The recorder is safe once you have surfaced, cleared
the water and held a steady exit.

## Take the offshore line

Choose Offshore · Recorder to start over the open sea. Wait for the dive
cue before pushing the stick. The same face that throws a clean hull into
the air lets a committed bow cut through. Follow the beacon bearing for
roughly 550 m under the swell. Watch depth, seabed clearance and lateral
drift. On a steep line the guidance can call for **TAP UP** as you pass
14 m. The degrees beside it still point toward the beacon. Make one short
pull and let the hull settle. Repeat only if the call returns. If you
overshoot the vent while submerged, keep the recorder coupled and turn
toward the displayed compass heading to try again.

On Sol and Stardust, look for **BANK LEFT** or **BANK RIGHT**. Tap
**A** or **D** for about 0.18 seconds. Release promptly on **EASE ROLL**
and let the hull settle. The cue takes the changing cross-current into
account. A small offset can drift back into the beam with no correction.

On Velvet, hold **Q** for **SLIDE LEFT** or **E** for **SLIDE RIGHT**.
Release when the slide call clears. Watch the second half of the cue for
a pitch tap or a request to idle. If the tide pushes you off line again,
repeat the correction.

### Find the quiet track

Offshore practice holds a faint second transmission from Velvet. The
regular recorder run and expedition need only the main track. For the
extra one, wait for **HI-FI**, tap **0** to cut the drive and glide
through the centre of the beam. Watch your water speed as the drive
spools down. Keep below the indicated Hi-Fi speed and within 2.5 m of
the 14 m target depth. If a correction appears, try a brief pitch tap,
then let the hull settle. Listen for 0.2 seconds inside 7 m of the buoy
without drive or boost. When the signal locks, advance Shift toward
half power for the exit. A clean recovery reveals the second track as
a cockpit transcript before the velocity report returns.

If only the main track comes home, the readout shows what happened at
the buoy. A time such as **0.07/0.20S** means the quiet signal was too
brief. The next line gives a correction for the repeat pass. For example,
**7.1M LEFT** means you passed left of the receiver. Start your right
slide earlier or hold it longer. Then compare the exit speed as usual.

Deeper water squeezes the cavity behind the hull. More of the hull gets
wet and drag rises. The extra pressure also suppresses noisy bubbles,
so you can carry a little more speed through a quiet pass. Too deep and
the beam misses the receiver. The model estimates local pressure from
water depth, gravity and the atmosphere, using the vapour pressure of
20 °C water. It approximates the drag increase and quiet speed from the
ratio of the pressure margin to water dynamic pressure.

In the solo 12 g approach, the vent call gives you time to pull before
the plume reaches the hull. If the course runs beside the vent, follow
the left or right correction first. A successful pull needs a measured
updraft from the plume during the ascent. If you sink again, catch the
jet on a fresh pull before surfacing.

## Try a second run

Repeat the same pull with one of these optional inputs. Practice records
your velocity at the first clear frame. Read the result once you settle.

| Hull | Input as the current lifts you | What to watch |
| --- | --- | --- |
| Sol-Drifter | Open the flaps with Space, then release at the retract cue. | A stronger rise trades away forward speed. |
| Velvet Saucer | Hold Q or E with Space under power. Center the jets and ease off the pull together. Late pulses get an earlier release call. | Read left or right slide speed. A steep exit may need a brief nose-down correction. |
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
