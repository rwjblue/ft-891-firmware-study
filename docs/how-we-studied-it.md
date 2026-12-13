# How we studied the FT-891

We started with Yaesu's manuals and the December 2022 update. We had
programs for three processors, but no source code. We wanted to know
whether the [Morse (CW) receive filter](how-the-radio-works.md) keeps
its width when you switch to voice and back.

## 1. Turn a manual entry into a question

Look up “width” in the Operating Manual and you'll find two different
filters. Menu 12-01 adjusts the audio peaking filter. For the receiver's
passband we needed the front-panel functions WDH (10) and NAR (7). The
[operator map](studies/operator-map.md) links each control to the printed
page. The CAT manual describes how a computer can query the radio.

We kept the band, tuning register (VFO) and frequency fixed. Otherwise a
band change could reset the filter and we'd blame the mode switch. In the
map we mark claims from the manuals `manual` until we can check them.

## 2. Identify the firmware

[Franco Venturi's earlier work](https://github.com/fventuri/ft891-internals)
gave us a starting point for the processors and update format. We mark
findings borrowed from other projects `upstream` until we check them.
The [input guide](sources.md) lists the official documents, usage terms,
downloads and local commands. You don't need the private archive or any
firmware to read the maps.

We recorded [SHA-256 fingerprints](../data/stock-2022-12.toml) for the
ZIP, each file inside it and each image we studied. That lets someone
else check they're looking at the same bytes before comparing addresses.

- The MAIN and PANEL files both end in `.SFL`. Unwrap either and you get
  393,216 bytes. The size won't tell you which processor they belong to.
- The DSP file ends in `.dat`. It contains a table that tells the processor
  where to load each section at startup. We put the sections at those
  addresses to follow references in memory. The updater still needs the
  original boot table.

## 3. Work out what a width code means

A label we recognized gave us a way in. We compared nearby labels with
the order in the manual, then followed the code that reads the table.

MAIN has two tables that convert a CW width code to hertz. One covers
several modes. Read code 4 from the start of that table and you get
1,100 Hz. The CW section starts 25 entries in. Count from there and you
get **250 Hz**, the same as in the CW-only table. All 17 entries agree.

We used [Ghidra](ghidra-decomp.md) to follow calls, branches and memory
references. A processor manual tells us which addresses are hardware
registers. A switch table lists places the program can jump to. If we
mistake that list for instructions, we miss whole branches. Ghidra can
also guess the wrong type for a variable. Before naming a routine we
check who calls it, what they pass in and how they use the result.

We record the name, address, board, evidence and rationale in the
[public map](firmware-map.md). A fresh analysis applies those names to the
private output. If we get a name wrong, we fix the map and regenerate
the C. We use `stock-binary` for findings we checked against the image.

## 4. Run the model and the original code side by side

We wrote a [small C model](../c/cw_width.c) of MAIN's choice. Then we ran
the model and the corresponding stock instructions on a simulated H8SX
processor, starting with the same inputs. One narrow-width path also sets
a bit in a separate status byte. A model that returned the right width
but missed that change was still wrong.

We then [switched modes in simulated MAIN](studies/cw-width.md). It kept
250 Hz, but the queue showed no new width request when we returned to CW.
We forced a resend to check we were watching the right queue. These runs
support the `cpu` tag for MAIN.

If DSP forgot the width, the screen could still show 250 Hz while a
wider filter let the neighboring station through. We followed the
[mode and width messages](main-dsp-protocol.md) into the [DSP code](dsp.md).
We [ran the DSP mode-change routine](dsp.md#executing-the-rx-mode-change)
on its own for all 90 changes between different modes. It cleared the
incoming mode’s record of the last filter width it used, but kept the
requested CW width. That test stops before calculating the new filter
coefficients. To find out what a receiver actually passes, we still need to [listen on a stock radio](studies/cw-width.md#receive-only-bench-card--still-open).

## 5. Put the boards back together in software

MAIN builds a message for the operating screen and PANEL draws it. If
they disagree about the position of a digit, each routine can pass its
own test and the display will still be wrong. We checked
[the message layout from both ends](studies/panel-frame20.md). Then we
connected two simulated CPUs, their serial links, timers, controls and
saved settings. The [same core](../sim/README.md) runs native tests and the
side-by-side browser demo. A scripted test can turn a dial and ask MAIN for
the new frequency over CAT. We model DSP replies and the radio hardware.

## 6. Try a patch on the virtual radio

Changing bands loads a different settings record. MAIN saves filter
settings there, then clears some of them when it loads the record again.
The [band-filters patch](https://github.com/rwjblue/ft-891-patches/tree/main/patches/band-filters)
changes two bytes in MAIN so the reset routine returns immediately.

The [test](https://github.com/rwjblue/ft-891-patches/blob/main/patches/band-filters/test_acceptance.py)
sets up a filter on 40 meters, switches to 20 meters and comes back. On
20 meters it checks that the 40 meter settings didn't follow us. Back on
40 meters it checks that our filter settings survived.

On [one patched FT-891](bench-2026-12-12.md), the operator saw each CW
band recall its own DNR and WIDTH settings on 20 and 40 meters, even
after a restart. In a later test with both MAIN and PANEL patched, CW
showed 300 Hz, SSB showed WIDTH off, and CW showed 300 Hz again on the
same band. This checks the display, not the audio passband or how an
unmodified radio handles the same mode change.

Skipping that reset can also restore a transmit frequency offset. Service
alignment depends on the reset, too. Before testing a change on a radio,
[patch authors](patch-workflow.md) check the other callers and write down
what to watch for on the bench.

For a larger change, we can put new code in unused flash and redirect a
call to it. The [catalog](https://github.com/rwjblue/ft-891-patches/tree/main/patches)
links to the source and tests. [891flash](https://github.com/fventuri/891flash)
applies the edits to an owner's copy of the update. We reserve `bench`
for observations on a physical radio.

## Follow the trail yourself

From the study root after [setup](../CONTRIBUTING.md#setup), these need no
vendor files, account or radio:

```sh
mise run study map --board MAIN --evidence cpu
mise run study progress
```

Look for `cw_request_decision` and `cw_last_queued_width` in the map.
The progress report shows today’s map next to a dated snapshot. A board
can reach 100% named functions in that snapshot and still have zero
`bench` rows. See [status and open questions](status.md) for the breakdown.

With your own [verified inputs](sources.md#decoding-local-main-panel-and-dsp-images),
`mise run study functions "$MAIN" --id 10` finds the label and
`mise run study cw-width "$MAIN"` checks the two tables. Keep the inputs,
Ghidra projects, listings and generated code private. Share the test
and what you observed.
