# H8SX CPU simulations (`tests/h8/`)

This directory holds the H8SX CPU simulation fixtures executed in GNU H8 simulator (`h8300-elf-run`) against verified decoded stock firmware bytes (`AH065_M_V0110.bin` / `AH065_P_V0101.bin`), alongside the H8 link/layout verification fixtures in `patch/`.

## What these simulations prove (and what they do not)

Every CPU simulation here runs **real stock H8SX machine code** linked at its original firmware addresses (or, for `display.x` and `splash/`, compiled H8SX code linked at its installed firmware addresses), not hand-written mocks of the routine under test. Keeping the confidence boundary explicit avoids false confidence before flashing a radio:

- **High confidence (`cpu` evidence — proven here):**
  - Exact control flow, flag bitmasks, signed/unsigned arithmetic, wraparound, and lookup-table indexing of the **included stock slices**.
  - Hook-site contracts inside those slices: tail-jump vs. `jsr` behavior, live caller-saved register independence (`ER0`–`ER3` clobbered on stub returns), and stack-pointer (`ER7`) balance.
  - Byte-for-byte agreement between an original C behavioral model (under [`c/`](../../c/)) and the real stock H8SX bytes across every tested input permutation.
- **Medium confidence (`stock-binary` only — NOT proven when stubbed):**
  - Any **stubbed callee** outside the linked stock slice (for example, downstream FRAM I/O, parameter adjusters, or upstream debouncers/scanners). Stubs verify *when* and *in what order* a callee is invoked, not what the stock callee does internally.
  - Cross-routine interactions between two separately isolated fixtures unless linked together into one image.
- **Zero hardware confidence (`bench = 0` — never proven by simulation):**
  - Physical SPI FRAM writes/endurance, real-time MAIN ↔ PANEL ↔ DSP serial timing, LCD flicker/contrast, physical button feel, and live coexistence with stacked community patches on an FT-891.

## Simulation index

| Fixture | Board | Stock bytes executed | What it tests | Stubbed boundary | How to run |
| --- | --- | --- | --- | --- | --- |
| [`key_dispatch/`](key_dispatch/README.md) | MAIN `01-10` | `0x00ce82`–`0x00d013` (`key_dispatch_hook`) + `0x02a6aa`–`0x02a6c7` (`inline_switch_dispatch`) — **418 B** | **1,091** input/output permutations across all states (`0..2` + out-of-range), guards, hold timer boundaries, teardown masks, and `key_event_flags` bit-0 suppress hooks vs. [`c/key_dispatch.c`](../../c/key_dispatch.c) | 14 external callees (`key_debounce`, `key_edge_scan`, 6 `key_*_dispatch` handlers, cleanup helpers) | `mise -E h8 -E sim run test-key-dispatch -- --main <MAIN.bin>` |
| [`multi_knob/`](multi_knob/README.md) | MAIN `01-10` | `0x00b902`–`0x00b9ef`, `0x00bae4`–`0x00baeb`, `0x00bd20`–`0x00c14f`, `0x02a6aa`–`0x02a6c7` — **1,348 B** | **1,063** input/output permutations covering encoder delta/wrap, 8-way screen priority, operating-screen routing, F-LIST cursor wrap, and the 45-way switch (18 adjustable vs. 27 idle no-op IDs) vs. [`c/multi_knob.c`](../../c/multi_knob.c) | 35 external helpers + 18 downstream parameter-adjustment handler bodies (`0x00c150`–`0x00c7de`) | `mise -E h8 -E sim run test-multi-knob -- --main <MAIN.bin>` |
| [`fram_io/`](fram_io/README.md) | MAIN `01-10` | `0x003762`–`0x003987` (`fram_read_byte`, `fram_read_block`, `fram_write_byte`, `fram_write_block`, `fram_spi_write_byte`, `fram_spi_read_byte`) — **550 B** | **768** input/output permutations covering all 256 TX/RX SPI byte values, block lengths `1..16`, 16-bit address wrap, IRQ2/Port F bit preservation, 3-phase write-protect framing, and register ABI vs. [`c/fram_io.c`](../../c/fram_io.c) | 2 external callees (`watchdog_service`, wire-level SPI Mode 3 monitor at `fram_spi_short_delay`) | `mise -E h8 -E sim run test-fram-io -- --main <MAIN.bin>` |
| [`toast_menu/`](toast_menu/README.md) | MAIN `01-10` | `0x004e38`–`0x004e53`, `0x00ba8c`–`0x00baeb`, `0x00fe20`–`0x00fe35`, `0x022f66`–`0x022fae`, `0x0234c8`–`0x024039`, `0x02a6aa`–`0x02a6c7` — **3,180 B** | **529** permutations covering `menu_save_if_dirty`, `menu_edit_step`, `softkey_get_focused_func_id`, the `0x022f6c` payload tail hook, and all 45 function IDs & modes of `panel_build_toast_overlay` vs. [`c/toast_menu.c`](../../c/toast_menu.c) | 15 external callees + `memcpy_bytes` recorder + `DAA`-free `bin16_to_bcd`/`bin8_to_bcd` stubs | `mise -E h8 -E sim run test-toast-menu -- --main <MAIN.bin>` |
| `oracle.s` + `compare.c` | MAIN `01-10` | `0x1f560`–`0x1f59d` (`cw_width_selector`), `0x1f3f8`–`0x1f415` (`cw_request_decision`), `0x1f59e`–`0x1f5bf` (widths) | **20,480** selector + **16,384** request-decision cases + all 17 Hz entries vs. [`c/cw_width.c`](../../c/cw_width.c) | Transport after request decision | `mise -E sim run test-h8 --main <MAIN.bin>` |
| `display.x` + `overlay.c` | PANEL `01-01` | Recompiled 254 B voltmeter overlay at release address | Exhaustive overlay rendering & watchdog/flush continuation order vs. [`c/voltmeter_display.c`](../../c/voltmeter_display.c) | Watchdog and flush continuation | `mise -E sim run test-h8 --gcc-image <image> --voltmeter-source <891flash>` |
| `splash/` | PANEL `01-01` | Installed startup/render/display slices from stock/rebuilt `.SFL` | Full-slice boot, startup hold, legend/indicator service order, and post-draw redraw simulation on installed PANEL H8SX images (host-only C check for 768 synthetic frames is separate: `mise run test-panel-splash`, which does not run installed H8SX slices) | Tick, transport, key input, and service stand-ins | `mise -E sim run panel-splash --gcc-image <image> [--tools <891flash> --stock-zip <ZIP>]` |
| `patch/` | MAIN / PANEL | H8 link & `objcopy` layout verification fixtures (`tests/h8/patch/verify.py`; does not execute CPU instructions) | Patch spec compiler, cave placement, and hook-branch verifier against a fictional H8 image or pinned `891flash` patch | Self-contained build/link harness | `mise run test-patch --gcc-image <image>` or `mise run test-patch --upstream <891flash>` |

See also [`docs/studies/`](../../docs/studies/) for the full write-ups and [`docs/status.md`](../../docs/status.md) for the live coverage and evidence dashboard.
