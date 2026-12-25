# PANEL 01-01 startup display

## Plain-English summary

When an FT-891 powers on, the front panel (`PANEL 01-01`) briefly displays the Yaesu startup logo on its 160×48 monochrome LCD before switching to the normal operating screen. This study rebuilds those stock startup and secondary-message display routines in original freestanding H8SX C and verifies two complete, finished `AH065_P_V0101.SFL` builds by running their decoded machine code through the unchanged stock caller inside the H8SX CPU simulator (`cpu` evidence):

- **Baseline build:** Reproduces stock PANEL startup pixel-for-pixel from our original C code.
- **Callsign build:** Draws the amateur radio callsign `N1RWJ` beneath the unchanged Yaesu logo during startup, then transitions to the exact same operating screen with zero stray pixels left behind.

**Key engineering constraint:** Flash space inside PANEL's display routines is tightly packed. To add the `N1RWJ` glyphs without growing into new flash allocations or altering stock logo art, the study also models the secondary startup screen (registered name, voltage, and flashing indicator) and safely reclaims duplicate blank glyph space inside existing font data.

**Looking to put *your* callsign on your FT-891?** This study is a fixed, hash-pinned proof of concept for original freestanding C replacement and CPU-level verification (there is no arbitrary callsign input here). For a ready-to-use custom startup logo tool, see `891flash`'s [`ft891customlogo`](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943/cmd/ft891customlogo).

**Hardware status:** **Untested on a physical FT-891.** Neither build has been sent to an updater or flashed to a radio. MAIN `01-10` and DSP `02-05` remain stock.

---

## Reproduce it

Requires the [H8 binutils and GCC setup](../h8-toolchain.md#full-h8-binutils-and-c-compiler-setup). Public checks need no vendor files; private verification uses your authorized copy of the [December 2022 Factory ZIP](../sources.md).

```sh
# Public checks (no Yaesu firmware required)
mise run check
mise run test-panel-splash
mise run panel-splash --gcc-image ft891-h8-cc:16.2.1

# Private build + installed H8SX simulation + delivery (outputs stay outside this repository (Git/jj))
TOOLS=/path/to/891flash
INTERNALS=/path/to/ft891-internals
STOCK_ZIP=~/Downloads/FT-891_Firmware_Update_2022_12.zip
NEW_PRIVATE_DIR=/private/path/to/new-splash-dir

mise run panel-splash --gcc-image ft891-h8-cc:16.2.1 \
  --tools "$TOOLS" --stock-zip "$STOCK_ZIP" \
  --reference-decoder "$INTERNALS/decode_sfl.py" --out "$NEW_PRIVATE_DIR"
```

- Omit `--out` to run full private verification and discard all temporary files.
- `--reference-decoder` points to the hash-pinned [`ft891-internals/decode_sfl.py`](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/decode_sfl.py) as an optional independent second check on every decoded byte. Because `mise.toml` no longer installs Python, using `--reference-decoder` requires a system `python3` on `PATH` (omit the flag if `python3` is unavailable).
- When `--out` is passed, the destination must be a new directory under an existing parent outside this repository (Git/jj). After both fresh builds and all checks pass, an atomic rename exposes `baseline/AH065_P_V0101.SFL`, `callsign/AH065_P_V0101.SFL`, and `receipt.json` together. No updater, MAIN file, or DSP file is emitted.

| PANEL file | Decoded SHA-256 | Complete SFL SHA-256 |
| --- | --- | --- |
| Factory | `c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef` | `a2241ec7178e01c031302bf040e26281b0fd5cf0697c6512a4924abed9691a72` |
| Baseline | `8ed905896709beaaf9071207400e406d35ef091f039203b28d6d81d7c4de962a` | `454a2de8595a57842e9e68d9134e52cb7287764e13c11f18f93ff56e3d40f549` |
| Callsign | `2fe8713a0da94c18aa50aad01cb1eb2396bb5cc30394131a91f407ad62973a03` | `ede9d8293547aebe79f3599bb0e92ffab922e6ed6e22817a17f9e836e42e7872` |

## What is rebuilt

The FT-891's 160×48 monochrome LCD framebuffer (`0xff24f6`) is laid out as **six 8-pixel-tall horizontal pages** (`6 × 160 = 960` bytes). Two core startup responsibilities are compiled from original freestanding C ([`c/panel_boot_h8.c`](../../c/panel_boot_h8.c), [`c/panel_boot_h8.x`](../../c/panel_boot_h8.x), [`c/panel_splash.c`](../../c/panel_splash.c), [`c/panel_splash.h`](../../c/panel_splash.h)):

1. **Clear:** Service the hardware watchdog timer, clear bit 0 of the display state without touching other bits, and zero all six LCD pages (960 bytes). The alternate all-ones fill entry still shares the same loop; its caller and entry remain stock.
2. **Draw:** Copy both pages of the stock 92×16 logo to `x=34–125`, `y=16–31`. On the startup request only, the callsign build also renders five original 5×7 glyphs (`N1RWJ`, [`c/panel_letters.h`](../../c/panel_letters.h)) at `x=65–93`, `y=34–40` (an empty stock rectangle with 4 one-column gaps and 2 clear rows below the logo). Stock logo artwork is untouched.

The callsign linker script ([`c/panel_callsign_h8.x`](../../c/panel_callsign_h8.x)) fits inside the existing display subsystem while keeping both logo call sites, display lifetime, watchdog, LCD service, and scheduler stock. Its title writer ([`c/panel_title_h8.c`](../../c/panel_title_h8.c)) uses 25 original glyph columns instead of a replacement bitmap, returns the original logo pointer in H8SX register `ER1`, and preserves the incoming condition-code register (`CCR`). Live partial registers at this call site matter: an earlier draft with pixel-perfect output failed because its carry flag differed.

**Two logo callers & why the second caller stays stock-equivalent:** Stock PANEL calls the shared logo-draw routine from two places — initial power-on boot (where the callsign should appear) and the secondary power-on message screen (command `0x70`, which shows a registered name, voltage, and optional flashing indicator). To distinguish them without changing callers, the draw routine checks a RAM startup tag byte. [`tools/splash/splashrequest.ts`](../../tools/splash/splashrequest.ts) stops execution at the shared draw entry across 13 stock cases (starting before application RAM init, through the real ready work and pre-draw LCD flush, across dirty/clean RAM seeds and clock increments): the tag was `0` on startup and `1` on the secondary message caller without assuming RAM starts zeroed.

**Secondary message screen & space reclamation:** The secondary caller's name, voltage, and flashing indicator are modeled cleanly alongside the callsign:

- [`c/panel_legend_h8.c`](../../c/panel_legend_h8.c) ([`c/panel_legend_h8.x`](../../c/panel_legend_h8.x)) trims trailing spaces/zeros, centers the name, and shares both fixed voltage draws (matching the stock font quirk where a two-character draw returns a pointer to the *second* character rather than past it). Original hold selection resumes at `0x22a2`.
- The indicator's two 41-column graphics represent the visible indicator and its blank erasure (not free flash). [`c/panel_tiles_h8.c`](../../c/panel_tiles_h8.c) points the blank erasure at 41 byte-identical columns inside six existing 7-column blank font glyphs, freeing the old blank resource to hold 11 bytes of voltage descriptor and the 25 callsign glyph columns while keeping the font, visible indicator, and logo untouched.
- [`c/panel_indicator_h8.c`](../../c/panel_indicator_h8.c) preserves the 70/30 blink counts and original renderer/flush calls; its off path restores both consumed `ER1` and loop-exit zero flag (`Z`). The asset audit checks descriptor extents, character mapping, and literal references across the interval (it does not rule out every conceivable computed pointer or on-device state).

## From source to observed pixels (`cpu` verification)

- [`tools/splash/splashcallsign.ts`](../../tools/splash/splashcallsign.ts) binds source snapshots and compiled objects to the GNU linker map, final load addresses, sizes, and relocated section hashes.
- [`tools/splash/splashbaseline.ts`](../../tools/splash/splashbaseline.ts) verifies the factory ZIP, member/board/revision identities, stock wrapper metadata (aside from checksum), and all **393,216 bytes** of each decoded image (every byte outside declared contributions must match stock). Both fresh builds must agree, and the independent decoder must match all 393,216 bytes.
- [`tools/splash/splashinstalled.ts`](../../tools/splash/splashinstalled.ts) links the **fresh decoded images** (never standalone renderer `.o` files) into CPU test ELFs, auditing every admitted ROM section before execution. PC (program counter) probes, deliberate simulator exit 37, record counts, terminal markers, and an off-path control detect an inert simulator.

| Per fresh build | What was checked in H8SX simulation |
| --- | --- |
| 364 service records **per variant** | Clean/dirty frames and two GPR/CCR (general-purpose/condition-code register) seeds across startup, two draws in one run, the second caller, and alternate white fill. All 8 registers including `SP`, `CCR`, display state, neighboring RAM bytes outside the framebuffer, all 960 framebuffer bytes, and call order match stock (only the expected 75 ink pixels differ during splash). |
| 37 simulated ready-handler calls | The callsign survives the seeded hold, then transitions to the ordinary operating message matching stock in full (including neighboring RAM bytes `(0x91, 0x00)` checked for out-of-bounds writes). The 43 lit caption coordinates also lit on the operating screen are ordinary stock pixels. Not a physical LCD timing measurement. |
| 2 initialized startups **per variant** | From before application RAM initialization (not hardware reset) through the real pre-draw flush and return from draw. Dirty tags, clock steps, 16 stack guard bytes, registers/`CCR`/`SP`, and the entire 40,926-byte application RAM interval match stock except the caption. A 1-bit fault injected in the decoded glyph changed exactly pixel `(65, 34)`. |
| 70 complete secondary messages **per variant** | All name lengths, padding styles, BCD nibbles, and hold branches across two ABI seeds. Watchdog/flush/return records and the full application RAM interval match stock. |
| 4 additional 200-poll sequences **per variant** | Secondary phase dispatcher produces 1 flush when disabled and 5 alternating flushes when enabled (251 indicator pixels toggled and restored). A 1-bit fault in the test-only blank font view changed pixel `(2, 38)` on the off flush. |

*Simulation limits:* Physical LCD bus transfer, hardware watchdog, elapsed time/ADC completion, inbound MAIN serial transport, and key scanning are stubbed or modeled per fixture.

## Stock code coverage (`data/reconstruction.toml`)

PC probes at individual stock instruction starts reached **370 unique stock bytes** across six display spans (logo 40, black entry 16, shared fill 20, message text through last font call 222, indicator on 36, indicator off 36), tracked in [`data/reconstruction.toml`](../../data/reconstruction.toml):

| Installed contribution | Baseline | Callsign |
| --- | ---: | ---: |
| Stock executable byte positions supplied by the source link | 76 | 364 |
| Compiler-generated executable bytes | 66 | 296 |
| Inline assembly bytes for target call/return and flag contracts | 10 | 68 |
| Read-only data (includes a 4-byte descriptor pointer in callsign) | 0 | 40 |
| Added padding or new executable allocation | 0 | 0 |
| Decoded bytes different from stock (code + data) | 25 | 342 |

The two variants overlap: **366** distinct stock executable byte positions (not 440) are supplied by at least one link. Earlier portable/model checks (768 synthetic host frames, 180-byte H8 model, stock-frame continuation replay, resident-sprite test) remain reproducible via `mise run check` and `mise run test-panel-splash`, though none substitutes for installed execution of the finished files.

## Provenance and audit checks

For provenance receipt verification of the published hashes above, private verification (`panel-splash --stock-zip ...`) inspects local Git/jj ancestry from commit [`8869cd0e`](https://github.com/rwjblue/ft-891-firmware-study/commit/8869cd0e1a87b7feae0f274afb23ba271cf6a32d) and audits commits touching fingerprinted splash inputs (`c/*`, `ft891study/*.py`, `tools/splash/*.ts`, its direct `tools/` dependencies, `tests/h8/splash/*`, `mise*.toml`, `mise*.lock`, `mise/tasks/panel-splash`, `data/reconstruction.toml`, `data/stock-2022-12.toml`, `data/voltmeter-source.sha256`). Those commits must be text-only changes authored by Robert Jackson; unrelated commits are recorded with `"audited": false` and do not block verification. Delivery (`--out`) additionally requires a clean working tree and the independent final-chain review recorded in `data/reconstruction.toml`.

## Before any hardware testing — untested on a radio

Neither `baseline/AH065_P_V0101.SFL` nor `callsign/AH065_P_V0101.SFL` has been tested on a physical FT-891. If you ever choose to test custom PANEL builds on your own hardware:

- Verify your radio's current board revisions (`18-01`–`18-03`) and all file SHA-256 hashes first.
- Record baseline stock startup and ordinary receive behavior beforehand.
- Establish a verified, documented hardware recovery path before flashing anything — **no recovery route means no flash**.
- Only physical on-radio testing can verify updater acceptance, LCD rendering/timing, clean disappearance of the callsign, normal front-panel keys/tuning, and ordinary receive display/audio across a second cold boot.
