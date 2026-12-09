# PANEL startup display: stock contract

Target: stock **PANEL 01-01**, identified by the [December 2022 profile](../data/stock-2022-12.toml), not just by filename. Addresses here are offsets in that specific decoded image. There is no hardware observation.

The [891flash logo tool](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943/cmd/ft891customlogo) locates a 92×16 asset. Replacing the asset isn't rebuilding the drawing code. The behavior under study is:

- The startup caller draws and then flushes the screen. The same stock drawing entry has **another caller**, outside this initial startup sequence. A change to the shared entry would not automatically be splash-only.
- Drawing first invokes the black/zero clear path. Stock-code inspection identifies one call to the watchdog service, a bit-0 clear (not a byte assignment) on a display state byte, and a clear of the entire 960-byte framebuffer. An alternate fill entry shares the tail of the loop. Do not treat the entire contiguous interval as one exclusive routine.
- The original bitmap is placed at columns 34–125, rows 16–31 of a 160×48 display. The first byte per source column goes to the lower page, the second to the upper page. No art is distributed here.
- A local stock CPU probe ran the two startup calls at their normal addresses with the watchdog and hardware flush replaced **only in the simulator**. From clean and dirty buffers it observed one watchdog visit and one flush, all 960 bytes matching the independently described layout, and both guards intact. The two input display-state bytes 0x00 / 0xb3 finished at 0x00 / 0xb2. With (0,0) at top left, the proposed 29×7 callsign occupies x=65–93 and y=34–40, inclusive. All pixels outside the logo rectangle, including that area, were clear in both sampled frames. It doesn't prove the splash lifetime, the next ordinary screen, or a hardware update.
- Progress is counted in [the reconstruction inventory](../data/reconstruction.toml) by **unique stock instructions on the path**, not by the size of compiler output or by counting the bitmap. The watchdog, flush and alternate fill entry are not reconstructed.

The [original C renderer](../c/panel_splash.c) has a separate host pixel oracle: `mise run test-panel-splash`. It checks 768 complete frames (baseline → callsign → baseline, all 256 starting state bytes), guard bytes and watchdog-call order with synthetic artwork. It does not install or execute these C routines in stock firmware.

## Run the target C and the stock oracle

Use the [existing H8 prerequisites](c-source.md#toolchain-use-the-891flash-mise-setup). The first command needs only public test data; the second additionally needs your authorized local stock archive:

```sh
mise -E sim run panel-splash --gcc-image ft891-h8-cc:16.2.1
mise -E sim run panel-splash --gcc-image ft891-h8-cc:16.2.1 \
  --tools "$TOOLS" --stock-zip "$STOCK_ZIP"
```

The two CPU fixtures are deliberately separate. The model ELF links the actual H8 C object into a test program **outside the radio image**. The stock ELF runs the original startup caller and drawing routines; its excluded hardware services are stand-ins, not an LCD or physical watchdog. The decoder, inputs and captured framebuffers stay in a private temporary directory outside Git/jj. Only aggregate results are printed.

| Check | Result with PANEL 01-01 |
| --- | --- |
| Initial splash | Stock and baseline C agree on all 960 bytes for both clean and dirty seeds. Callsign C differs only by the specified pixels; a subsequent C baseline removes them. Both guards survive the splash, and the watchdog stub sees the incoming state before clearing. |
| Startup hold | The stock caller flushes once, then the frame is unchanged through 37 calls to the **fixture's ready handler**. These are calls in a seeded CPU experiment, not 37 measured LCD frames. The fixture stands in for ready flags, one startup service, inbound MAIN transport, and keys. It routes a neutral synthetic operating message to the stock message handler. |
| Next ordinary screen | The stock sequence reaches a distinct operating-screen flush. Starting at the stock caller’s flush with the recorded **stock** register/CCR context, the C-produced callsign remains through the seeded hold, then disappears. Both replays match the original service sequence, register snapshots, state byte and all 960 ordinary-screen bytes. This substitutes a framebuffer in a test, not the return path of installed code. The upper neighboring byte changes during the ordinary **stock** redraw, from 0x69 to 0x00; both replays match this. It is not padding one can assume stays constant. The neutral ordinary frame has a fixed regression fingerprint and retains only 43 of the 75 lit callsign positions, not the complete lettering or a blank rectangle. |
| Shared paths | The second stock caller draws the unlettered logo. The alternate stock fill entry fills all 960 bytes with ones. Neither result tests an installed C replacement. |
| Harness controls | Two initial snapshots must agree on all eight registers and the condition codes; completion requires the marker and deliberate exit 37. The C test-call stack and ER4–6 are checked. The runtime check also rejects a one-pixel defect in a separate test-only entry. A temporary defect in the target glyph's final row passes the baseline check but fails the callsign framebuffer comparison. |

**Still missing: an installed source link.** The H8 GCC 16.2.1 model object has 180 executable bytes and 25 bytes of original lettering data. It is not a drop-in for the two stock responsibilities' 76 unique executable bytes, some shared. An additional size check using unresolved test arrays and a compile-time constant variant produced 68 executable bytes for baseline and 150 plus 25 data bytes for callsign. These sizes describe these builds, not a lower bound on possible implementations. The fixture's C calling convention is not evidence about a replacement at the stock caller. The public logo tool replaces an asset; the fixed voltmeter reproducer doesn't provide a splash-module interface. Neither a bitmap change nor a fixture ELF closes this gap.

There is **no baseline or callsign SFL** from this study, no installed-range or output hash, and no bench or updater-acceptance claim. The next integration input is a source-linkable PANEL project or a documented graphics-module interface with startup-only scope. With such an input, test both decoded final candidates from the real caller, including the shared paths and normal-screen transition, and compare fresh builds before handing anything to an operator. Private inputs and outputs stay outside Git; do not connect a radio to run a software check.

### Operator handoff — not cleared for a bench update

- Keep the known factory archive and board versions. Record stock logo, time to normal display, keys/tuning and normal receive audio on the same setup.
- Before considering a separate operator-authorized update, require the two verified PANEL artifact hashes, receipt, a matching board/version, and a credible documented recovery route for that hardware. **None of the CPU fixture outputs is a candidate.** No recovery route or mismatching input means stop.
- If a later verified build receives a separate bench authorization, compare startup, callsign appearance/disappearance, ordinary receive display/audio and keys/tuning with stock, then repeat after a cold boot. Record what wasn't tested. One visible logo is not evidence of general radio usability.
