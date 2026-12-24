# Does CW WIDTH survive a mode change?

**Why this matters:** On the FT-891, **CW WIDTH** is the Morse-code receive filter bandwidth controlled by the front-panel `WDH` (Width) and `NAR` (Narrow) functions. When you switch from CW to SSB and back to CW on the same band and VFO (`CW → SSB → CW`), two things need to stay in sync: the width **number MAIN remembers and shows on screen**, and the actual **audio filter passband the DSP applies**. Because MAIN skips sending a new WIDTH command to DSP when it thinks the width code hasn't changed, the screen and the DSP filter could theoretically diverge if DSP resets on a mode change.

**Current answer:** We expect the width to survive a mode change on the same band and VFO. Stock MAIN and PANEL retain the selection and skip a repeat `0x34` command in the simulator. Separately, [executing the DSP mode-change routine](../dsp.md#executing-the-rx-mode-change) preserves the CW command but sets the incoming cached width to `999` (`cpu`). That explains why the filter should rebuild without another command. **We have not measured the passband on hardware.** Band changes, memory recall and toggling WDH are separate questions.

## What can be reproduced from stock MAIN `01-10` (`stock-binary`)

After [Node setup](../../CONTRIBUTING.md#setup), run `mise run study cw-width "$MAIN"` with your [decoded MAIN `01-10` image](../sources.md#decoding-local-main-panel-and-dsp-images) (`MAIN=/path/to/AH065_M_V0110.bin`). The command runs offline without Python and reads two independent lookup tables directly from the image instead of guessing a formula:

| Question | Static observation (`stock-binary`) |
| --- | --- |
| Which value does MAIN select? | In the CW selector (offset `0x1f560`), `WDH` enabled selects one of two saved width codes depending on `NAR`. With `WDH` off, it returns a fallback code instead of overwriting the saved width. |
| What units are those codes? | They are **table indices**, not Hz. The CW width table starts at `0x1f59e`. The general width-to-Hz lookup at `0x1f66c` uses a second table at `0x1f6f2`; its CW branch (`0x1f6ca`) adds `25` to the code before indexing. Omitting that `+25` offset makes code `4` look like 1,100 Hz instead of 250 Hz. |
| Do both tables agree? | All 17 big-endian CW entries match the CW slice of the general table: code `4` = 250 Hz, code `11` = 1,200 Hz, and `WDH`-off fallbacks `9` (narrow) / `15` (normal) = 500 Hz / 2,400 Hz. These are nominal table values, not acoustic measurements. |

- Reader code: [`tools/study-cw-width.ts`](../../tools/study-cw-width.ts) (verifies the `+25` offset and both fallback codes).
- Optional disassembly of just the selector and CW index helper on your terminal: `mise -E h8 run study cw-width "$MAIN" --assembly` (see [Optional host H8 disassembler](../h8-toolchain.md#optional-host-h8-disassembler-mise--e-h8)).

## Behavioral C model & H8SX differential tests (`cpu`)

[`c/cw_width.c`](../../c/cw_width.c) is an original C behavioral reconstruction compiled for H8SX and checked against stock MAIN code in the [built-in H8SX simulator](../h8-toolchain.md#built-in-mit-h8sx-simulator-and-differential-tests) (`mise run test-h8 --main "$MAIN"`). It is a verification model, **not** installed into a firmware update.

- **Selector equivalence (20,480 H8 comparisons):** Checked against the isolated 62-byte stock MAIN selector across inputs for the returned width code, resulting status byte, unchanged width fields, and flags. All 17 C width-to-Hz entries also match both stock tables.
- **Request-decision equivalence (16,384 H8 comparisons):** Checked against the 30-byte stock cache decision after selection across every 5-bit width code, every last-queued byte, and both force-resend states (normal vs. forced). The request/no-request decision and resulting cache byte match stock.
- **Subtle side effect caught by differential testing:** When `WDH` and `NAR` are both on, the selector sets bit 7 of a separate status byte and other paths leave it set (for example, starting at `0x25`, narrow selection followed by `WDH`-off leaves `0xa5`, not `0x25`). Its downstream meaning outside this routine is not yet established.
- **Limits:** Proves behavioral equivalence on specified inputs up to (not including) queue transport. Does not establish instruction timing, CPU return flags, DSP behavior, or on-radio passband.

## What a CPU-only mode-switch run observed (`cpu`)

These are **recorded observations from earlier offline H8SX simulator runs** (booting stock MAIN firmware with synthetic pre-populated VFO state and simulated timer/ADC inputs, with no physical front panel, DSP, or audio path — not rerun by CI):

| Case | MAIN before → after | What reached MAIN's outbound queue on return |
| --- | --- | --- |
| 40 m, VFO A, `CW → LSB → CW`; `WDH` on, `NAR` off | 1,200 → 1,200 Hz | Mode change only; no fresh CW WIDTH entry |
| VFO B, `CW → USB → CW`; `WDH` on, `NAR` on | 250 → 250 Hz | Mode change only; no fresh CW WIDTH entry |
| Control: force a fresh WIDTH request on return | 1,200 → 1,200 Hz | CW WIDTH queued as 1,200 Hz, not a default |
| Controls: start with `WDH` off | 2,400 Hz normal or 500 Hz narrow before & after | Both saved width codes stayed intact |

Because MAIN compares the selected width against its **last queued** width, an unchanged code need not enqueue a fresh WIDTH request to DSP. That proves MAIN did not erase the setting, **not** that the physical DSP kept its prior filter when it received the mode-change command.

## Stock dual-MCU regression (`cpu` plus a DSP decision model)

Run `node sim/tests/verify-rx-widths.ts /path/to/decoded` with stock MAIN
01-10 and PANEL 01-01. This is separate from the historical seeded runs:
it boots with fresh simulator FRAM and drives CAT on the same 40 m VFO.
The [generator](../../sim/tests/verify-rx-widths.ts) tries all 17 CW width
codes plus four out-of-range CAT numbers with NAR both ways. CAT numbers start at one, DSP codes at zero.

- NAR accepts codes 0–9, normal accepts 9–16. Both include 500 Hz.
- All 18 accepted cases check a trip through LSB and back. The mode
  commands arrive without a new CW width write. The RX IF model predicts
  a rebuild on each mode change, not a measured passband.
- The 16 wrong-bank and eight out-of-range cases must return an error and leave the prior
  selection intact, with neither a width command nor a predicted rebuild.

## Receive-only bench card — still open

On [one patched FT-891](../bench-2026-12-12.md), the initial MAIN-only test checked **band** changes and a restart. With MAIN and PANEL patched, the same-band **mode** test showed 300 Hz in CW, WIDTH inactive in SSB and 300 Hz again in CW. That confirms the displayed value on this radio, not the received audio or the result with stock firmware.

**Have a stock FT-891 on your desk?** You can help answer the open hardware question in about two minutes with **zero transmitting, zero firmware changes, and zero resets**:

1. Record your radio's three installed versions (`18-01 MAIN`, `18-02 DSP`, `18-03 LCD`). Keep band, VFO, and frequency fixed.
2. Start in **CW** with a clearly non-default `WDH` setting (for example, 250 Hz or 1,200 Hz). Record four things:
   - the displayed numeric width,
   - whether `WDH` is highlighted,
   - the `NAR` state, and
   - if observable against a steady received signal/tone, the audible passband.
3. Switch to **SSB** and straight back to **CW** without changing bands. **Read the display and listen before touching `WDH` or `NAR`.** Record the same four observations (or mark any item "not observed").
4. **If you have a signal generator or swept receive test:** Sweep the same receive stimulus at fixed level before and after the mode switch, and include a **positive control** (deliberately pick a much wider/narrower CW width and confirm your sweep clearly resolves the difference). Without a positive control, an unchanged sweep is inconclusive.

Please share your observations by opening an issue on [rwjblue/ft-891-firmware-study](https://github.com/rwjblue/ft-891-firmware-study/issues) with your firmware versions and the four before/after notes.

*Interpreting results:* If the displayed number changes, check whether MAIN fell back to `WDH`-off defaults or overwrote the saved width. If the number stays right while the audio passband widens, the investigation shifts to DSP state (see [upstream DSP notes](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/DSP_FIRMWARE_ANALYSIS.md); this study does not yet model DSP execution).
