# PANEL startup display

**Stock-behavior baseline:** H8 C for both drawing responsibilities runs from a decoded, privately rebuilt PANEL 01-01 update, through the unchanged stock startup caller. **Callsign:** the C draws `N1RWJ` correctly in a separate fixture; that variant is **not** in a verified update. The private command discards its temporary baseline rather than delivering half a pair. There is no hardware or updater observation.

## Reproduce the comparisons

Use the [891flash mise toolchain and GCC prerequisites](c-source.md#toolchain-use-the-891flash-mise-setup). The first two commands need no vendor files. The public H8 run also builds the bounded C and checks its three final section fingerprints, without an encoder or update. The third authenticates your local [December 2022 ZIP](../data/stock-2022-12.toml):

```sh
mise run test-panel-splash
mise -E sim run panel-splash --gcc-image ft891-h8-cc:16.2.1
mise -E sim run panel-splash --gcc-image ft891-h8-cc:16.2.1 \
  --tools "$TOOLS" --stock-zip "$STOCK_ZIP"
```

Add `--reference-decoder /path/to/ft891-internals/decode_sfl.py` for a second decode of stock and the finished baseline. The optional script must match [the pinned Internals source](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/decode_sfl.py). Both decoders produced the same 393,216-byte stock PANEL, SHA-256 `c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef`. Neither the verifier nor CI downloads firmware. Only original C and its declared header go into the compiler container; no host mounts. Wrapper, artwork, traces and simulator executables stay in a private temporary directory outside checkouts.

## What stock does

The [891flash logo tool](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943/cmd/ft891customlogo) identifies a 92×16 bitmap. The two reconstructed responsibilities, their half-open ranges, and remaining dependencies are in the [ledger](../data/reconstruction.toml).

1. **Clear:** call the watchdog, clear bit 0 of the display state byte without changing the others, and zero the entire 960-byte framebuffer. An alternate all-ones fill enters the same loop. The alternate entry itself remains stock.
2. **Draw:** place the first byte of each source column on the lower page and the second on the upper page. The unchanged logo occupies x=34–125, y=16–31 on the 160×48 screen. There is a second stock caller outside the initial startup; a change affecting both callers is not startup-only.

The stock caller then flushes. The test substitutes the hardware flush, watchdog, ready handler/flags, a startup service, inbound MAIN transport and key input. The seeded hold has 37 ready-handler calls, not 37 measured LCD frames. A neutral synthetic operating message reaches the stock handler and produces a distinct ordinary display. No physical timing or device acceptance follows from that run.

## Baseline: source to finished wrapper to execution

The [bounded C unit](../c/panel_boot_h8.c) and [linker script](../c/panel_boot_h8.x) fit the **existing function entries**. Neither caller changes; no executable space is added. With GCC 16.2.1 and the pinned binutils, the three intervals are:

| Responsibility | Final linked bytes | Bytes different from stock |
| --- | ---: | ---: |
| Draw both pages | 40 | 21 |
| Watchdog/state/black entry | 16 | 0 |
| Shared framebuffer fill loop | 20 | 4 |

Of the 76 linked bytes, 66 are compiler-generated and 10 implement the return and carry-preserving loop ABI in inline assembly. There are no extra artwork, data or padding bytes. The 16 identical bytes come from the C link too. This measures **two responsibilities and 76 stock executable bytes**, not 76 different bytes or a percentage of the radio. The other fill entry, both callers, ordinary renderer, logo, scheduling and device services are unchanged in the decoded image.

The [baseline verifier](../ft891study/splashbaseline.py) fingerprints the exact source snapshots and object, checks the GNU link map against the ELF's three named loadable sections, and requires pinned addresses, lengths and relocated fingerprints. The 891flash encoder consumes the linked image with stock metadata. Only the wrapper checksum field may change in the header. A fresh decode must match the complete link, including every untouched byte, and the full fingerprints:

| Temporary stock-behavior baseline | SHA-256 |
| --- | --- |
| Complete decoded image | `8ed905896709beaaf9071207400e406d35ef091f039203b28d6d81d7c4de962a` |
| Complete AH065_P_V0101.SFL | `454a2de8595a57842e9e68d9134e52cb7287764e13c11f18f93ff56e3d40f549` |

The H8 executable for the packaged test imports **only bytes decoded from that SFL** plus the test harness. It never links the C object alongside them. All eight imported image spans are compared at their load addresses before every run; two declared fixture exits are not stock bytes. PC watchpoints at each original entry interrupt the unchanged stock caller's execution at the expected observer prefix; an off-path control completes normally with the deliberate exit 37 and terminal marker.

Across clean/dirty frames and two register/CCR seeds, 364 complete service records agreed between the stock and packaged baseline ELFs. Each record includes all eight registers, CCR, display-state byte, both neighboring bytes and all 960 framebuffer bytes (7,680 pixels). This includes boot, two draws in one CPU run, the second caller and alternate fill. A draft that got the pixels and stack right but changed carry failed with the second ABI seed. Outside startup, the ordinary redraw changes the upper neighboring byte from 0x69 to 0x00 in both runs. Its fixed frame fingerprint is checked; it is not a blank screen.

## Callsign: separate evidence, not packaged

The [portable C renderer](../c/panel_splash.c) and its independent pixel oracle check 768 complete host frames: baseline → callsign → baseline across all 256 initial state bytes. The lettering is 29×7 at x=65–93, y=34–40: one-column gaps, two completely blank rows beneath the logo, and the last glyph row on page 5. That entire rectangle is clear in the stock splash. A one-pixel defect fails the H8 frame check. The model's linked 180-byte executable section has SHA-256 `7e618826ead8770c204186a7e7f7709a431645792bf76ab95621837f4fb59d88`; its 25 glyph bytes are original.

At the stock caller's first flush, substituting the C callsign frame **and replaying the recorded stock register state** shows the expected hold and ordinary redraw. Both replays reach the same ordinary frame, including the neighbors (0x91, 0x00). Only 43 of the 75 lit callsign positions are lit on the ordinary frame; those are stock content, not residual lettering. This substitution does not show a return from a packaged callsign renderer.

A second route was tested against the actual PANEL: the [Internals display analysis](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/PANEL_FIRMWARE_ANALYSIS.md) names a two-page sprite operation. With a [CPU-only caller](../tests/h8/splash/tiles.s), it draws the existing logo from its original address, then the C unit's five original tile columns per letter with four blank separators. The observed result matches all 960 expected bytes. Asking the stock operation for zero vertical shift instead of two draws at row 32 rather than 34; exactly 82 pixels differ. These are calls from test code with seeded graphics parameters, **not** a source-linked startup caller. The immediate startup sequence has the draw followed directly by its flush. Under the fixture's identical starting inputs, the two callers produce identical observed input state at the first watchdog; that experiment supplies no startup selector.

For scale, ordinary C trials using that native sprite operation in a synthetic link measured 38 bytes for the lettering draw alone, 74 for an always-lettered clear and two draws, and 90 with an explicit caller-provided choice. A two-record loop measured 100 executable bytes plus 16 bytes of descriptors. These trials omit the stock return ABI and restoration of graphics parameters. They are not sizes of linked candidates and not lower bounds.

### Which draw is this?

A [separate read-only CPU test](../ft891study/splashrequest.py) now stops **at the shared draw entry**, before its first instruction. The normal application call to RAM initialization, intervening ready work, LCD initialization/flush and the first draw call all come from the authenticated stock decode. This test does not start from reset. It substitutes the hardware ADC completion, watchdog and elapsed-time wait; it advances the raw timer sample, **not** the ready flags or the display tag. No device is attached.

With initial tags `0`, `1` and `0xa5`, a nonzero countdown and the ready-handler gate initially set, the **startup** tag was `0` at entry at both clock steps. The **message** caller set it to `1` for all three seeds. Starting at just the message's final call instead preserved `0xa5`: that truncated path is not a valid selector test. A PC probe reached the pre-draw LCD flush's tag reset; another at the later conditional writer did not fire. As a positive control the same stock writer left the tag alone with countdown 0 or 2 but selected tag 1 and dispatched its action at 1. These 13 observations distinguish the two stock requests in this model; they are not evidence that a callsign renderer has been packaged.

### What the second caller must keep

After drawing the logo, the message caller renders a registered name (up to ten characters) and a voltage. The [second C unit](../c/panel_legend_h8.c) trims trailing spaces and zero bytes, centers the name on a six-column pitch, and prepares the voltage digits, decimal point and unit. Its [CPU-only link](../ft891study/splashlegend.py) takes **184 bytes of the 206-byte text-preparation span**. Its final font call, hold selection, flush and return stay in stock code. No part of this experiment is in the packaged baseline.

The test now runs that **complete message caller** against stock and the C stage: 35 message cases with two register/CCR seeds. At the watchdog, flush and return it compares all registers (including the stack pointer), CCR, display state, neighbors, full frame and the **40,926-byte application RAM initialization interval**. It does not compare bytes on the simulated stack. All 70 comparisons matched, including the countdown of 500 on the flagged path and 0–1,500 on the low-nibble path. Changing only the registered name, then only the voltage, yielded three distinct final frames. PC probes reached the C entry and original continuation. A probe at the first address of the 22-byte remainder did not fire in the probed case; it does not cover interior addresses. This is measured room in a source reconstruction, **not** an installed callsign or proof the combined source fits.

Two smaller shortcuts failed. Treating the resident font renderer as a GCC-convention call corrupted live registers. Omitting its second parameter setup changed display scratch even on frames whose pixels happened to match. Calling the real registered-name renderer with `N1RWJ` at the requested origin also gave **34 wrong pixels**: five ASCII bytes and a stock font call cannot stand in for these original glyphs.

The factory ZIP is the starting input; an operator SDK is not a prerequisite. The open question is how to compile this selection and its pixels without disturbing the second caller, the shared fill or service behavior. Changing the bitmap data alone cannot draw on pages 4 and 5, and changes the logo. Neither the 180-byte model nor a 150-byte constant-callsign test build establishes a minimum possible size. The [FT-710 display reconstruction](https://github.com/Reid-n0rc/FT-710_Firmware/blob/6552747ba9bc7f0c8e30b1081195963296e175e2/src/display/README.md) is a differential-test precedent, not a compatible ABI (Cortex-A9).

### Combined source fit

The [fixed callsign link](../c/panel_callsign_h8.x) now fits both presentations: 364 executable bytes in existing display functions and 40 non-executable bytes in identified display data. Both stock call sites retain their original targets. On a zero request the [title writer](../c/panel_title_h8.c) lays out five original glyphs at runtime. It returns the unchanged source for the stock-style two-page copy. The message request skips lettering and uses the same copy. The name/voltage code shares both voltage calls and leaves the original hold selection in place.

The secondary message also has a flashing indicator. Its two 41-column graphics are the visible indicator and a blank erasure. Both are live, not padding. The [read-only source data](../c/panel_tiles_h8.c) binds its off descriptor to 41 identical blank columns inside six existing seven-column font glyphs. It uses 36 bytes of the formerly separate blank image for the two-character voltage record and five glyph cells; the stock font, visible indicator and power-on art stay intact. The [phase entries](../c/panel_indicator_h8.c) keep their 70/30 counts, restore the consumed ER1 and loop-exit Z, and call the same renderer and flush. The asset audit checks the whole pointer value and interior literals. This does not rule out every possible computed pointer on hardware.

In the combined CPU link, 356 stock-vs-study startup, hold, redraw and alternate-fill event records matched except for the specified splash pixels. All 70 full message comparisons and four further 200-poll comparisons matched, including both ABI seeds. With the indicator enabled, five flushes alternated between two frames; with it disabled there was one. These are simulated polls, not physical timing. An independent source review approved this **combined source checkpoint**, not the finished-update chain.

## Operator handoff — no bench authorization

Keep the factory archive untouched. No MAIN or DSP update is generated. No callsign pair is available for a bench session. Before any separately authorized hardware work, require both verified hashes, matching board/version, a record of stock behavior and a credible documented recovery route. No recovery route means no flash. Only an operator can establish actual startup appearance, disappearance of the callsign, normal keys/tuning and receive display/audio across cold boots, updater acceptance and recovery.
