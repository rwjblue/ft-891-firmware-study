# PANEL 01-01 startup display

Both private update candidates execute from their **finished SFL decodes** through the unchanged stock caller in H8 simulation. The baseline reproduces stock. The other build draws `N1RWJ` beneath the original logo during startup, then reaches the same operating screen with no residual pixels. Neither file was sent to an updater or radio. MAIN 01-10 and DSP 02-05 remain stock.

## Reproduce it

Use the [891flash mise tools and H8 GCC setup](c-source.md#toolchain-use-the-891flash-mise-setup). The public checks work with no vendor input. The private command requires your authorized copy of the [December 2022 factory ZIP](sources.md); it never obtains firmware for you.

```sh
mise run check
mise -E sim run panel-splash --gcc-image ft891-h8-cc:16.2.1

mise -E sim run panel-splash --gcc-image ft891-h8-cc:16.2.1 \
  --tools "$TOOLS" --stock-zip "$STOCK_ZIP" \
  --reference-decoder "$INTERNALS/decode_sfl.py" --out "$NEW_PRIVATE_DIR"
```

Private verification, even without output, requires the local Git/jj study checkout. It checks ancestry from [`8869cd0e`](https://github.com/rwjblue/ft-891-firmware-study/commit/8869cd0e1a87b7feae0f274afb23ba271cf6a32d) and audits only commits that change a path matching the globs used for the receipt’s source fingerprints. Those commits must be authored by Robert Jackson, and their matching paths must have numeric Git `--numstat` counts (text changes). Merge commits are compared to their first parent. The receipt lists all other commits with `"audited": false`.

Delivery additionally requires a clean working copy and the recorded independent final-chain review. Choose a trusted parent directory you control: the Git/jj checks and exclusive rename are not a permissions check on that parent.

Omit `--out` to run the same verification and discard all temporary files. The optional [second decoder](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/decode_sfl.py) is hash-pinned; it was used for this study. The destination must be new, under an existing directory outside Git/jj. After both fresh builds and all checks pass, an exclusive directory rename exposes `baseline/AH065_P_V0101.SFL`, `callsign/AH065_P_V0101.SFL` and `receipt.json` together. No updater, MAIN file or DSP file is emitted. Only original source and declared headers enter the offline compiler containers. No firmware, artwork, listings, CPU executables or private frames belong in the checkout or a review.

| PANEL file | Decoded SHA-256 | Complete SFL SHA-256 |
| --- | --- | --- |
| Factory | `c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef` | `a2241ec7178e01c031302bf040e26281b0fd5cf0697c6512a4924abed9691a72` |
| Baseline | `8ed905896709beaaf9071207400e406d35ef091f039203b28d6d81d7c4de962a` | `454a2de8595a57842e9e68d9134e52cb7287764e13c11f18f93ff56e3d40f549` |
| Callsign | `2fe8713a0da94c18aa50aad01cb1eb2396bb5cc30394131a91f407ad62973a03` | `ede9d8293547aebe79f3599bb0e92ffab922e6ed6e22817a17f9e836e42e7872` |

## What is rebuilt

1. **Clear.** Service the watchdog, clear bit 0 of the display state without changing the others, and clear all six pages (960 bytes). The alternate, all-ones entry still uses the shared fill loop. Its caller and entry remain stock.
2. **Draw.** Copy both pages of the existing 92×16 logo to x=34–125, y=16–31 on the 160×48 screen. On the startup request only, the callsign build also typesets five original 5×7 glyphs at x=65–93, y=34–40. The stock rectangle is empty. There are four one-column gaps and two clear rows below the logo. The artwork is never changed.

Both builds compile the [same freestanding C for these responsibilities](../c/panel_boot_h8.c). The [callsign link](../c/panel_callsign_h8.x) fits within the existing display subsystem, retaining both logo call sites and the original display lifetime, watchdog, LCD service and scheduler. Its [title writer](../c/panel_title_h8.c) uses 25 original glyph columns, not a replacement bitmap. It returns the original logo pointer in ER1 and preserves the incoming CCR. The site's live partial registers matter: a draft with correct pixels but the wrong carry failed.

**Why the second caller stays stock-equivalent:** the [request test](../ft891study/splashrequest.py) stops at the shared draw entry. Starting before application RAM initialization, after the real ready work and pre-draw LCD flush, the startup tag was zero for three dirty/clean seeds and two raw clock increments. The full message caller set one for all three seeds. Entering too late preserved the dirty tag; countdown controls distinguished an armed transition from an inert one. These 13 stock cases are not based on assuming RAM starts zero.

The second caller also presents a registered name, a voltage and, when requested, a flashing indicator. The [text code](../c/panel_legend_h8.c) trims trailing spaces/zeros, centers the name, and shares the two fixed voltage draws. With two characters the stock font returns a pointer to the **second character**, not past it. The original hold selection starts at `0x22a2`. The earlier 184/206-byte text-preparation experiment is a separate CPU checkpoint, not the installed text stage.

The indicator's two typed 41-column graphics are the visible indicator and its blank erasure, not free flash. Its [new off pointer](../c/panel_tiles_h8.c) selects 41 byte-identical columns inside six existing seven-column blank font glyphs. The old blank resource holds 11 bytes of voltage descriptor and 25 glyph columns; the intervening and trailing bytes remain stock. The font, visible indicator and logo are unchanged. The [phase functions](../c/panel_indicator_h8.c) keep their 70/30 counts and original renderer/flush calls; the off path restores the consumed ER1 **and** loop-exit Z. The asset audit checks descriptor extents, character mapping and literal references to the full interval. It does not claim to rule out every conceivable computed pointer or on-device state.

## From source to observed pixels

The [fixed layouts](../ft891study/splashcallsign.py) bind source snapshots and objects to the GNU map, final load addresses, sizes and relocated section hashes. The [offline packager check](../ft891study/splashbaseline.py) requires the exact factory ZIP/member/board/revision identities, stock wrapper metadata except for its checksum, and the **whole** decoded image: every byte outside the declared contributions must equal stock. The complete output fingerprints above are required. There is no arbitrary patch input. Both fresh builds agreed on sources, objects, installed regions, decoded images and wrappers. The independent decoder agreed on all 393,216 bytes of each image.

The [installed tests](../ft891study/splashinstalled.py) link the fresh decodes with a test harness, **never with independently compiled renderer objects**. The admitted ROM sections in every CPU ELF are checked before execution. The boot/hold fixture imports eight spans with two declared test exits. PC probes, deliberate simulator exit 37, record counts, terminal markers and an off-path control detect an inert simulator.

| Per fresh build | What was checked |
| --- | --- |
| 364 service records **per variant** | Clean/dirty frames and two GPR/CCR seeds; startup, two draws in one CPU run, the other caller including its assignment, and alternate white fill. All eight registers including SP, CCR, display state, both neighbors, all 960 frame bytes and call order are compared. Only the expected 75 ink pixels differ during splash. |
| 37 simulated ready-handler calls | The caption survives the seeded hold, then the neutral operating message reaches the original renderer. The ordinary frame matches stock in full, including its nonblank content and neighbors `(0x91, 0x00)`. The 43 lit caption positions also lit in that frame are ordinary stock content. This is not measured LCD timing. |
| Two initialized startups **per variant** | From before application RAM initialization (not reset) through the real pre-draw flush and **return** from draw. Dirty tags, differing clock steps, 16 stack guard bytes, registers/CCR/SP and the full 40,926-byte application RAM interval match stock except the caption. A CPU-only one-bit fault in the decoded glyph changed exactly pixel `(65,34)`. |
| 70 complete secondary messages **per variant** | All name lengths, both padding styles, every BCD nibble and both hold branches, with two ABI seeds. Watchdog/flush/return records and the entire application RAM interval match stock. Changing only name, then only voltage, gives three different frames. |
| Four additional 200-poll sequences **per variant** | The actual secondary phase dispatcher produces one flush when disabled, five alternating between two frames when enabled. Exactly 251 indicator pixels change; the following on phase restores them. A one-bit fault in the test-only blank font view changes pixel `(2,38)` at the off flush. |

The physical LCD transfer, watchdog, elapsed time/ADC completion, inbound MAIN transport and key input are stubbed or modeled as appropriate to each fixture. The initialized-startup test runs the actual pre-draw LCD code with simulated hardware readiness; the boot/hold fixture instead observes LCD calls and supplies ready events. The tests compare SP at service boundaries and guard regions in the initialized startup, not every byte in inactive stack slots.

## How much stock code does that cover?

PC probes at **individual stock instruction starts** reached 370 unique bytes in six display spans: logo 40, black entry 16, shared fill 20, message text through its last font call 222, indicator on 36 and off 36. This counts the two initial responsibilities and their required secondary presentation, not the entire font library or radio. See the [range ledger](../data/reconstruction.toml).

| Installed contribution | Baseline | Callsign |
| --- | ---: | ---: |
| Stock executable byte positions supplied by the source link | 76 | 364 |
| Compiler-generated executable bytes | 66 | 296 |
| Inline assembly bytes for target call/return and flag contracts | 10 | 68 |
| Read-only data (includes a four-byte descriptor pointer in the callsign build) | 0 | 40 |
| Added padding or new executable allocation | 0 | 0 |
| Decoded bytes actually different from stock (code + data) | 25 | 342 |

The two variants overlap: **366**, not 440, distinct stock executable byte positions are supplied by at least one link. Inline-assembly counts come from a separately labeled assembly/link whose complete relocated sections must remain identical; they are not estimated from source lines. The private receipt records the section-level accounting, tool/input/output hashes, commit inventory, controls and limitations.

Earlier evidence is still independently reproducible: 768 complete synthetic host frames, the separate 180-byte H8 model, stock-frame continuation replay and the resident-sprite test (wrong row: 82 pixels). Those tests helped find the contracts; none substitutes for running the finished files. The [891flash logo tool](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943/cmd/ft891customlogo) and [FT-891 Internals](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/PANEL_FIRMWARE_ANALYSIS.md) supplied leads, not the installed-execution evidence.

An independent reviewer approved the combined source checkpoint and a second reviewer approved the final image-to-execution and delivery chain **with notes**. The notes clarified the checkout and output-parent prerequisites and strengthened the synthetic test for rejecting a bad second build. The reviewers inspected original source and test evidence; they did not receive or run the private images.

## Operator card — no bench authorization

Leave the radio and factory ZIP untouched. Before any **separately authorized** bench work, verify board/revision and both file hashes, record stock startup and ordinary receive behavior, and establish a credible, documented recovery route for that hardware. **No recovery route means no flash.** Only operator observations could establish updater acceptance, physical rendering/timing, disappearance of the caption, normal keys/tuning and receive display/audio on a second cold boot. A passing splash alone would not establish general radio usability.
