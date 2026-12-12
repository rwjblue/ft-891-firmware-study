# How does the radio work?

You're listening to a Morse signal on an FT-891. You narrow the receive
filter to 250 Hz and the station next door disappears. You switch to
voice and back to Morse. If the screen still says 250 Hz, you know which
width the radio requested. You have to listen to find out whether the
other station came back.

## Three processors, two paths

- **Controls:** keys and dials → PANEL ⇄ MAIN ⇄ DSP. PANEL also drives the display and LEDs. MAIN manages saved settings and RF controls.
- **Receive signal:** antenna → radio-frequency circuits → intermediate frequency → DSP → audio → speaker.

**PANEL** reads the keys and dials and draws the screen. **MAIN** decides what
a button or dial means right now, keeps your settings and controls the
radio hardware. **DSP** (digital signal processor) filters the signal and
recovers the audio. The signal doesn't pass through the display processor.

The receiver shifts the part of the band you want to an **intermediate
frequency**, where it can use the same filters no matter where you tune.
A width of 250 Hz describes how narrow a slice the filter should let
through, not the pitch of the Morse tone. Turn the volume up and both
stations get louder. Narrow the filter and you can keep one while cutting
the other.

Each processor runs its own firmware. Hold **F** and turn **MULTI** to
check the [three version menus](hardware.md). **18-03 LCD VERSION** tells
you which program runs on PANEL. We'll use the [December 2022 versions](architecture.md).

## Turn MULTI with WIDTH selected

1. **PANEL reports motion.** It scans the keys and counts turns of the
   dials. It sends those readings to MAIN over a serial link.
2. **MAIN interprets the turn.** The same MULTI knob can scroll a menu,
   adjust a selected function or tune. In Morse mode (CW), with **WDH**
   active, MAIN selects a width. **NAR** selects between separate narrow
   and normal settings. Turning WDH off selects a fallback without erasing
   those settings. [Follow the knob](studies/multi-knob.md) or
   [find a different control](studies/operator-map.md).
3. **MAIN tells PANEL what to draw.** For the normal operating screen MAIN
   sends a [message containing display fields](studies/panel-frame20.md),
   and PANEL turns those fields into pixels. Neither board samples the
   speaker output to get that number.
4. **MAIN tells DSP what to do.** On a separate link, MAIN can send a
   short code for the selected width. In CW, code 4 means 250 Hz. DSP uses
   the mode and filter settings to process the signal. A narrower passband
   can reject a nearby station while keeping the tone you're listening to.

## Switch to voice and back

Stay on the same band and tuning register (VFO). MAIN remembers the last
CW width it queued. When you return from single sideband voice (SSB), it
can ask for CW mode **without sending the same width again**.

That only works if DSP remembers the width too. In the [DSP firmware](dsp.md),
the stored CW setting survives the mode change. DSP clears its record of
the filter width it last set up for the mode you’re entering. That gives
it a reason to rebuild the filter using the saved value. We expect the
narrow filter to return, but we haven’t measured the passband on a radio.

**Try the [receive-only comparison](studies/cw-width.md#receive-only-bench-card--still-open)**
with a stock radio. Note the display *and* what you hear before touching
WDH again. A single tone right in the middle might pass through both a
wide and a narrow filter; it won't tell you whether the edges moved.

## What else goes through MAIN?

- **Changing bands or memories** can load a different group of settings.
  A VFO is more than the frequency on the screen. MAIN keeps working
  copies in RAM and saves records in nonvolatile memory called FRAM.
  [Band recall](studies/vfo-band-copy.md) is a different experiment from
  changing mode. Reinstalling program code isn't a way to restore settings.
- **A logging program** talks to MAIN through the serial control interface
  called [CAT](cat.md). Reading the frequency is a second view of MAIN's
  state, not an independent measurement of the received signal.
- **On transmit**, DSP can turn microphone audio into a modulated signal.
  MAIN coordinates [receive/transmit switching and radio-frequency hardware](main-rf-tx.md).
  MAIN also turns readings into [meter values](studies/tx-meters.md) for
  PANEL. Seeing a power bar move in a simulator doesn't mean RF was generated.

The [browser simulator](https://ft891.n1rwj.com/simulator.html) runs the
MAIN and PANEL programs from your own update. It models DSP replies, not
receiver audio. You can explore the controls there without connecting a radio.
For the evidence behind this tour, read [How we studied the FT-891](how-we-studied-it.md).
