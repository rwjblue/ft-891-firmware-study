# Does CW WIDTH survive a mode change?

**On a seeded MAIN-only run, yes. On a physical FT-891, we don't yet know.** This is about CW → SSB → CW on the same band and VFO. Changing bands, recalling a memory, or deliberately resetting WDH would be different experiments.

## What can be reproduced from stock MAIN 01-10

Run `mise run study cw-width "$MAIN"` on the [identified image](sources.md). The command reads two independent lookups; it does not calculate a bandwidth from a guessed formula.

| Question | Static observation |
| --- | --- |
| Which value does MAIN select? | In the CW selector (file offset `0x1f560`), WDH enabled selects one of two saved width codes, according to NAR. With WDH off it returns a fallback instead of overwriting the saved width. |
| Which units are those codes in? | They are **indices**, not Hz. The separate CW width table starts at `0x1f59e`. The general width-to-Hz reader at `0x1f66c` uses a second table at `0x1f6f2`. Its CW branch at `0x1f6ca` adds 25 to the code before indexing. Forgetting that addition makes code 4 appear to mean 1,100 Hz instead of 250 Hz. |
| Do the tables agree? | All 17 big-endian CW entries match the CW slice of the general table. Code 4 is 250 Hz; code 11 is 1,200 Hz. WDH-off codes 9 (narrow) and 15 (normal) correspond to 500 Hz and 2,400 Hz. These are nominal widths, not measurements. |

The [reader](../ft891study/cw.py) reads the index adjustment and both fallback codes from the image. [Optional assembly output](../CONTRIBUTING.md#read-the-cw-selector) shows just the selector and the short CW index helper. No firmware bytes or listing are required in this repo.

The [C reconstruction](../c/cw_width.c) is now executable on H8SX. [Differential tests](c-source.md) check both the selector's result and a set-only status bit, not just the nominal widths.

## What a CPU-only mode-switch run observed

These are **observations from earlier offline runs**, not outcomes synthesized by the table reader or rerun by CI. The runs started after boot with distinct VFO data, selected a mode with the stock picker, and let MAIN's refresh run. Timer and ADC-ready inputs were simulated; the physical panel, DSP and audio path were absent.

| Case | MAIN before → after | What reached MAIN's outbound queue on return |
| --- | --- | --- |
| 40 m, VFO A, CW → LSB → CW; WDH on, NAR off | 1,200 → 1,200 Hz | Mode change, no fresh CW WIDTH entry |
| VFO B, CW → USB → CW; WDH on, NAR on | 250 → 250 Hz | Mode change, no fresh CW WIDTH entry |
| Separate control: require a fresh WIDTH request on return, as in case A | 1,200 → 1,200 Hz | CW WIDTH was queued as 1,200 Hz, not a default |
| Separate controls: start with WDH off | 2,400 Hz normal or 500 Hz narrow, before and after | Both saved width codes stayed intact |

The selected VFO's saved values survived in those runs. MAIN compares against its **last queued** width, so an unchanged code need not produce another WIDTH request. That is not a DSP acknowledgment. Neither the static reading nor the trace tells us what the physical DSP does with its prior filter when it receives the mode change. No fix follows from this result alone.

## Receive-only bench card — still open

On stock firmware, note all three installed versions and hold band, VFO and frequency context fixed. Start in CW with a clearly nondefault WDH setting. Record the numeric width, whether WDH is highlighted, the NAR state and (if observable) the passband against a steady received signal. Change to SSB and back to CW without a band change. **Read before toggling WDH or NAR.** Record the same four observations, or mark one “not observed.” No transmission, firmware change, or reset is needed.

A steady tone can reveal an audible difference; it can't measure a filter width on its own. To compare passbands, sweep the same receive stimulus at fixed level and settings before and after the mode change. Run a **positive control**: deliberately select a substantially different CW width and verify that the sweep resolves the difference. Without that control, an unchanged sweep is inconclusive.

If the number changes, distinguish the saved-width and fallback paths. If only the audio changes, investigate DSP state separately; don't call it an erased setting. The [public DSP analysis](https://github.com/fventuri/ft891-internals/blob/main/DSP_FIRMWARE_ANALYSIS.md) describes filter banks, but this project has no verified execution model that connects the WIDTH request to active DSP coefficients. A digital replay, even if established, would still not be a physical passband measurement.
