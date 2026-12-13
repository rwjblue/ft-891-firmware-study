# Decompilation progress, coverage and confidence

This page gives an honest accounting of how far the study has come across **MAIN 01-10**, **PANEL 01-01**, and **DSP 02-05** — what has been decompiled, what is named, what is understood and simulated, what is still unknown, and what has (or has not) been tested on real hardware.

Run the live offline report at any time without firmware:

```sh
mise run study progress
```

## Four separate kinds of progress

A single "percent complete" number would be misleading in firmware reverse engineering. This study tracks four distinct dimensions and never conflates them:

1. **Mechanical decompilation** — Can Ghidra disassemble every function and decompile it to C without truncation, failures or timeouts, with inline jump tables resolved? *(Snapshot counts from private `MANIFEST.toml`, checked in under [`data/progress/`](../data/progress/).)*
2. **Symbol mapping & naming** — How many functions, RAM variables, I/O registers, and data tables have original names recorded in [`data/map/`](../data/map/)? *(Measured live by `mise run study map --coverage` and milestone snapshots in `data/progress/`.)*
3. **Behavioral reconstruction & CPU simulation** — Which routines have been reimplemented in original H8 C and verified against stock code in the H8SX simulator? *(Tracked in [`data/reconstruction.toml`](../data/reconstruction.toml) and the case studies.)*
4. **On-radio bench verification (`bench`)** — What has actually been observed on a physical FT-891? *(Currently **0 map rows** across all three boards.)*

## Board-by-board summary

The static snapshots use Ghidra 12.2. Each board records its own study
revision. Run `mise run study progress` to compare the recorded map
digests with the current maps.

| Snapshot | Study commit | Study build | Processor module |
| --- | --- | --- | --- |
| [MAIN 01-10](../data/progress/MAIN-01-10.toml) | `bad71772` | `cpkt.3` | `http:ft891-h8` v1.1.0-ghidra12.2 |
| [PANEL 01-01](../data/progress/PANEL-01-01.toml) | `f785c41f` | `cpkt.2` | `http:ft891-h8` v1.1.0-ghidra12.2 |
| [DSP 02-05](../data/progress/DSP-02-05.toml) | `3a2a0254` | `cpkt.3` | `http:ft891-c6000` v1.3.0-ghidra12.2 |

All three boards lift cleanly with **0 truncated, 0 failed, and 0 timed-out** functions: MAIN resolves 144 inline switch call sites (142 switches, including the 16-bit selector at `0xd99c` → `0x2a6ac`), PANEL drops the non-function fixture boundary at `0x001a00` (168 functions), and DSP lifts all 277 functions without truncation under the [study’s decoder corrections](ghidra-decomp.md#pinned-ghidra-toolchain). These are static lifting checks, not executed runtime behavior. Naming coverage is independent of these checks.

| Metric | MAIN 01-10 (H8SX/1653) | PANEL 01-01 (H8SX/1653) | DSP 02-05 (TI C6746) |
| --- | ---: | ---: | ---: |
| Stock archive member | `AH065_M_V0110.SFL` (546,612 B) | `AH065_P_V0101.SFL` (140,014 B) | `AH065_V0205.dat` (124,260 B) |
| Decoded image / Used bytes | 393,216 B / 192,814 B (49.0%) | 393,216 B / 50,743 B (12.9%) | 262,144 B L2 / 124,180 B (47.4%) |
| Decompiled cleanly (`ok` / `truncated` / `failed`) | 1,352 / 0 / 0 | 168 / 0 / 0 | 277 / 0 / 0 |
| Inline jump-table dispatchers | 144 call sites checked (142 switches) | 3 call sites checked (3 switches) | N/A |
| Decompiler warnings (total / expected call-fixups\*) | 352 / 113 | 23 / 3 | 2,469‡ / 0 |
| **Functions named in `data/map/`** | **1,352 / 1,352 (100.0%)** | **168 / 168 (100.0%)** | **277 / 277 (100.0%)** |
| Named function bytes | 145,902 / 145,902 B (100.0%) | 20,964 / 20,964 B (100.0%) | 67,218 / 67,218 B (100.0%) |
| High-fan-in functions (≥10 callers) named | **47 / 47 (100.0%)** | **6 / 6 (100.0%)** | **5 / 5 (100.0%)** |
| Call-graph edges to named callees | **5,397 / 5,397 (100.0%)** | **585 / 585 (100.0%)** | 757 / 758 (99.9%) |
| Undefined bytes in used image (Ghidra) | 3,451 B (1.8%; 106 ranges) | 5,435 B (10.7%; 35 ranges) | 44,034 B (35.5%; 140 ranges) |
| Unique I/O registers referenced (named) | **109 / 110 (99.1%)** | **48 / 58 (82.8%)**† | **22 / 23 (95.7%)**§ |
| Unique RAM addresses referenced (named) | **930 / 930 (100.0%)** | **314 / 314 (100.0%)** | **693 / 696 (99.6%)**§ |
| Unique flash/ROM data addresses referenced (named) | **306 / 474 (64.6%)**‖ | **178 / 186 (95.7%)**¶ | **36 / 36 (100.0%)** |
| Public `study map --coverage` (sized flash/L2 rows) | 30,136 / 192,814 B (15.6%) | 24,666 / 50,743 B (48.6%) | 432 / 124,180 B (0.3%) |
| On-radio `bench` rows | **0** | **0** | **0** |

*\*`call-fixups` are Ghidra's expected injection notices where our inline switch-dispatcher hook replaces the stock jump-table call.*
*†The 10 unnamed PANEL I/O addresses (`0xfffb00`–`0xfffb26`, `0xfffba2`/`0xfffba3`/`0xfffba6`) lie outside the H8SX/1653 Rev. 1.00 manual's register table and are intentionally left unnamed (see [PANEL 01-01 firmware](panel.md)).*
*‡On C674x, `C674xFlow.java` eliminated all `jumptable_not_recovered` (34→0) and `indirect_jump_as_call` (34→0) warnings and cut `treating_indirect_jump_as_return` (29→1); 2,319 of the remaining 2,469 warnings are benign `removing_unreachable_block` notices where Ghidra prunes provably-false predicated delay-slot and `AMR = 0` circular-addressing branches.*
*§The C6746 map no longer treats `0x80000000` as shared RAM. This removes four false reference sites at two addresses. The remaining unnamed DSP references are one apparent I/O address (`0x01f04134`) and three apparent RAM addresses (`0x11835570`, `0x1183d70a`, `0x1183ffff`). These are `MVK`/`MVKH` constant-pairing artifacts, not verified memory accesses.*
*‖On MAIN `01-10`, the remaining 168 unnamed flash addresses in `data-refs.tsv` are predominantly inline switch jump tables inside function bodies (already recovered automatically by `InlineH8sx.java`) and immediate constants (such as `0x2020`, `0xf448`, `0xfb50`), leaving 10,781 / 10,952 (98.4%) total MAIN data reference sites named.*
*¶On PANEL `01-01`, the 8 remaining unnamed flash addresses in `data-refs.tsv` are the 6 inline switch jump-table sites inside `draw_function_grid_layout`, `draw_dsp_popup`, and `vector_rxi4` plus two non-address constants (`0x0041e`/`0x0041f`) inside the zero-filled vector-table pad, so 100% of genuine referenced PANEL flash tables, bitmap fonts, and LCD artwork are named (1,822 / 1,870 total data reference sites = 97.4%).*

**Bottom line in plain English:**
- **PANEL `01-01` is completely mapped across functions, RAM, and genuine ROM tables in static analysis:** All 168 functions (including the 9 indirect glyph renderers), all 585 call edges, all 314 referenced RAM addresses, and all 178 genuine referenced flash descriptor, font, and LCD artwork tables (`24,666 B`, 48.6% of used flash) are named and documented end-to-end in [PANEL 01-01 firmware](panel.md). Of the remaining 5,435 B of undefined flash, 3,072 B is zero-filled padding between the vector table and boot entry (`0x00400`–`0x00fff`) and 2,363 B is unreferenced legacy code/data.
- **DSP `02-05` has names for every function and all genuine RAM and flash references in this snapshot:** All **277 / 277 functions** (67,218 B, 100.0%), all 5/5 high-fan-in routines, 757/758 call edges (99.9%; the sole unnamed edge is `dsp_vec_reset → 0x11800020` in unloaded low L2), all 22 genuine TI C6746 peripheral MMRs referenced in the snapshot, all **693 / 693 genuine referenced L2 RAM addresses** (99.6% raw; all 115 `B14`-relative near-data `.bss` scalars, all 123 `.cinit`-initialized filter/RTS tables, and 80 `.far`/`.bss` buffer and state rows), and all **36 / 36 referenced flash constants (100.0%)** are mapped and documented in [DSP 02-05 firmware](dsp.md) (1,545 / 1,550 total data reference sites = 99.7%).
- **MAIN `01-10` is completely mapped at both the function and RAM levels in static analysis:** All **1,352 / 1,352 functions** (145,902 B, 100.0%), all 47/47 high-fan-in routines, all **5,397 / 5,397 call edges (100.0%)**, and all **930 / 930 referenced RAM addresses (100.0%)** are mapped (`stock-binary`) across boot/reset, FRAM/VFO/memories/scan, all 11 MAIN ↔ PANEL screen builders and the SCI4↔SCI5 PANEL update bridge, UI/encoders/soft-keys/alignment, CAT + CAT Auto-Information (`AI`), ATAS-120A, SCI4↔SCI2 DSP update bridge, 54-opcode DSP protocol, filters, CW keyer, RF synthesis/PLL/dual-DDS, 8-channel audio DAC + 10-channel RF DAC, meters, TX/RX sequencer, CTCSS/DCS, FC-50 tuner, 191-bin scope sweep, the 302-byte Factory Alignment / Calibration table, and all referenced Numbered Menu settings (`01-01`–`16-22`). Together with PANEL (`168/168` functions, `314/314` RAM) and DSP (`277/277` functions, `693/693` genuine RAM), **1,797 / 1,797 (100.0%)** discovered functions and **1,937 / 1,937 (100.0%)** genuine referenced RAM addresses across all three FT-891 processors are named.
- **0 rows across all three boards are bench-verified on real hardware (`bench = 0`).**
- **Note on `study map --coverage`:** Because unsized map rows contribute 0 bytes to `study map --coverage`, that metric measures explicitly sized flash spans (mostly static data tables) rather than named code. Use `mise run study progress` to see both public map bytes and static function/call-graph naming shares together.

## Evidence breakdown across checked-in map rows

Each row in [`data/map/`](../data/map/) carries one of five [evidence levels](sources.md#evidence-levels):

| Board | `manual` | `stock-binary` | `cpu` | `bench` | `upstream` | Total rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **MAIN 01-10** | 373 | 2,226 | 188 | 0 | 35 | 2,822 |
| **PANEL 01-01** | 373 | 416 | 49 | 0 | 1 | 839 |
| **DSP 02-05** | 103 | 366 | 361 | 0 | 0 | 830 |

*Every verified stock symbol previously imported from `fventuri/891flash` has been promoted to `stock-binary`. The remaining `upstream` rows are 28 MAIN community patch allocations/bounds outside stock firmware (20 patch caves in erased flash `0x2f130`–`0x2fe00`, 7 patch-scratch RAM buffers `0xff6200`/`0xff8f00`–`0xff8f20`, 1 heuristic RAM bound `0xff8e37`), 7 inherited MAIN `upstream`-named rows (`display_task`, `mode_change_task`/`mode_change_call`, `frequency_tx_task`, `dial_motion_flags`, `main_dial_counter`/`dial_shadow_reference`) whose upstream labels differ from verified stock behavior documented in [MAIN core architecture](main-architecture.md), and 1 PANEL patch-cave placement (`0xc640`).*

## Subsystem comprehension matrix

Comprehension stages: **Unmapped** → **Anchored (`upstream`/labels)** → **Mapped (`stock-binary`)** → **Modeled (`cpu`)** → **Rebuilt in C (`cpu`)** → **Bench-Verified (`bench`)**.

### MAIN 01-10

| Subsystem | Map files | Stage | Highest evidence | Study / C source | What is still unknown |
| --- | --- | --- | --- | --- | --- |
| H8SX/1653 I/O registers & vectors | `MAIN-01-10/registers.tsv`, `vectors.tsv` | Mapped | `manual` / `stock-binary` | [Firmware map](firmware-map.md), [MAIN core architecture](main-architecture.md), [MAIN RF & TX](main-rf-tx.md) | Remaining low-priority peripheral register details beyond mapped timers/SCIs/ADC/DAC. |
| Inline switch dispatcher (`0x2a6aa` / `0x2a6ac`) | `MAIN-01-10.tsv` | Modeled | `cpu` | [Ghidra & decomp](ghidra-decomp.md#inline-jump-tables) | Semantics of the 144 call sites (142 recovered switches) that use it. |
| Numbered menus & front-panel labels | `MAIN-01-10.tsv`, `menus.tsv` | Modeled | `cpu` | [Toast & menu](studies/toast-menu.md), [Menu items & TX power](studies/menu-items.md), [`c/toast_menu.c`](../c/toast_menu.c), [`c/menu_items.c`](../c/menu_items.c), [Operator map](studies/operator-map.md), [`panel_ui.py`](../ft891study/panel_ui.py) | Remaining 151 per-item cases inside the 159-way menu dispatchers (`0x00fe36`–`0x017036`) outside `04-01`, `11-07`, and `16-01`–`16-06`. |
| CW WIDTH selection & request cache | `MAIN-01-10.tsv` | Modeled | `cpu` | [CW WIDTH](studies/cw-width.md), [`c/cw_width.c`](../c/cw_width.c) | Whether physical DSP preserves audio passband on `CW → SSB → CW`; meaning of bit 7 on the selector's status byte. |
| Boot, scheduler, interrupts & top-level tasks | `MAIN-01-10/runtime.tsv`, `boot-reset.tsv`, `ram-low.tsv`, `ram-high.tsv`, `rom-core-ui.tsv` | Mapped | `stock-binary` | [MAIN core architecture](main-architecture.md), [MAIN RF & TX](main-rf-tx.md) | On-radio timing & hardware verification (`bench`). |
| Core utilities & VFO working-buffer spine | `MAIN-01-10/utils.tsv`, `vfo-popups.tsv`, `ram-low.tsv`, `ram-high.tsv`, `rom-core-ui.tsv` | Modeled | `cpu` | [VFO swap](studies/vfo-swap.md), [VFO copy & band select](studies/vfo-band-copy.md), [`c/vfo_swap.c`](../c/vfo_swap.c), [`c/vfo_band_copy.c`](../c/vfo_band_copy.c) | On-radio verification (`bench`). |
| CAT command parser, AI diff engine & handlers | `MAIN-01-10/cat.tsv`, `cat-ai-atas-dsp.tsv` | Mapped | `stock-binary` / `manual` | [MAIN CAT commands](cat.md), [`cat.py`](../ft891study/cat.py) | Individual per-item cases inside `EX` (`0x15a84`/`0x17036`) and on-radio CAT verification (`bench`). |
| MAIN ↔ PANEL serial link (SCI5) & screen builders | `MAIN-01-10/panel-link.tsv`, `panel-screens.tsv` | Modeled | `cpu` | [Toast & menu](studies/toast-menu.md), [0x20 frame contract](studies/panel-frame20.md), [`c/toast_menu.c`](../c/toast_menu.c), [`c/panel_frame20.c`](../c/panel_frame20.c) | Non-`0x20` screen payload bitfields and on-radio serial timing (`bench`). |
| MAIN ↔ DSP command catalog, filters, update bridge & CW keyer | `MAIN-01-10/dsp-link.tsv`, `dsp-opcodes.tsv`, `filters.tsv`, `cw-keyer.tsv`, `cw-keyer-helpers.tsv`, `cat-ai-atas-dsp.tsv` | Mapped | `stock-binary` / `cpu` | [MAIN DSP protocol & CW keyer](main-dsp-protocol.md), [DVS setup](main-dsp-protocol.md#when-main-queues-the-dvs-initialization-command), [DVS notifications](main-dsp-protocol.md#dvs-notifications-on-main), [mode queue](main-dsp-protocol.md#rx-and-tx-mode-commands-0x31-and-0x51), [TX passband](main-dsp-protocol.md#tx-passband-command-0x55), [Menu items](studies/menu-items.md), [CW WIDTH](studies/cw-width.md) | DSP processing role of [startup command `0x52`](main-dsp-protocol.md#startup-command-0x52) and on-radio hardware (`bench`) confirmation. |
| Persistent SPI FRAM storage, VFO records, memories, QMB & scan | `MAIN-01-10/storage.tsv`, `fram-fields.tsv`, `vfo.tsv`, `memory.tsv`, `scan.tsv` | Modeled | `cpu` | [FRAM I/O](studies/fram-io.md), [VFO swap](studies/vfo-swap.md), [VFO copy & band select](studies/vfo-band-copy.md), [`c/fram_io.c`](../c/fram_io.c), [`c/vfo_swap.c`](../c/vfo_swap.c), [`c/vfo_band_copy.c`](../c/vfo_band_copy.c) | 3 unknown bytes (`+0x01`, `+0x08..+0x09`) inside the 90-byte VFO record, unreferenced FRAM space above `0x5569`, and physical FRAM endurance (`bench`). |
| Front-panel keys, encoders, editors, service alignment & 44 actions | `MAIN-01-10/controls.tsv`, `ui-actions.tsv`, `alignment.tsv`, `vfo-mode-actions.tsv`, `editor-filter-actions.tsv` | Modeled | `cpu` | [Key dispatcher](studies/key-dispatch.md), [Downstream key/soft-key/CLAR](studies/key-softkey.md), [MULTI knob router](studies/multi-knob.md), [Patched-image H8SX sim](studies/patch-sim.md), [`c/key_dispatch.c`](../c/key_dispatch.c), [`c/key_softkey.c`](../c/key_softkey.c), [`c/multi_knob.c`](../c/multi_knob.c) | Remaining downstream key handlers outside `[A]`/`[B]`/`[C]`/`[CLAR]` and on-radio key/knob timing (`bench`). |
| TX/RX meters, DAC banks & supply voltage (`VDD`) | `MAIN-01-10/meters.tsv`, `meters-dac-helpers.tsv` | Modeled | `cpu` | [FM deviation DAC](main-rf-tx.md#fm-deviation-on-port-a), [Cross-board TX/RX meters](studies/tx-meters.md), [Menu items & TX power](studies/menu-items.md), [`c/tx_meters.c`](../c/tx_meters.c), [`c/menu_items.c`](../c/menu_items.c), [Voltmeter C](studies/voltmeter-c.md) | Calibration curve units and on-radio meter/SWR linearity verification (`bench`). |
| RF frontend, PLL/DDS, TX/RX sequencer, CTCSS/DCS, tuners & scope | `MAIN-01-10/tx-rx.tsv`, `rf-synth.tsv`, `synth-math.tsv`, `rf-scan-timers.tsv`, `tuner.tsv`, `scope.tsv`, `ctcss-tuner-tx-helpers.tsv`, `rom-rf-ctcss.tsv` | Mapped | `stock-binary`; `cpu` for [AM/FM selection](main-rf-tx.md#am-and-fm-selection-on-port-d) and [Port A audio DAC writes](main-rf-tx.md#fm-deviation-on-port-a) | [MAIN RF & TX](main-rf-tx.md) | Remaining 3.5 KB of unreferenced/auxiliary ROM bytes (1.8% of used flash) and on-radio verification (`bench`). |

### PANEL 01-01

| Subsystem | Map files | Stage | Highest evidence | Study / C source | What is still unknown |
| --- | --- | --- | --- | --- | --- |
| H8SX/1653 I/O registers & vectors | `PANEL-01-01/registers.tsv`, `vectors.tsv` | Mapped | `manual` / `stock-binary` | [PANEL 01-01 firmware](panel.md) | 10 board-specific I/O addresses outside the H8SX/1653 Rev. 1.00 manual. |
| Boot, hardware init, interrupts & main-loop scheduler | `PANEL-01-01/startup.tsv`, `tasks.tsv`, `ram.tsv` | Mapped | `stock-binary` | [PANEL 01-01 firmware](panel.md) | Physical clock crystal / exact hardware timing on bench. |
| Key scan, rotary encoders, ADC `AN0`, LEDs & PWM dimming | `PANEL-01-01/input.tsv`, `ram.tsv` | Mapped | `stock-binary` | [PANEL 01-01 firmware](panel.md) | Electrical mapping of individual key-port bits to physical buttons. |
| MAIN ↔ PANEL SCI4 serial link (`0xf0`/`0xe0`/`0xe1` & 11 RX cmds) | `PANEL-01-01/link.tsv`, `ram.tsv` | Modeled | `cpu` | [0x20 frame contract](studies/panel-frame20.md), [PANEL 01-01 firmware](panel.md) | Non-`0x20` RX dispatch paths and on-radio serial capture (`bench`). |
| Display pipeline, screens, overlays, fonts, artwork & LCD transfer | `PANEL-01-01/display.tsv`, `rom-tables.tsv`, `ram.tsv` | Modeled | `cpu` | [Cross-board TX/RX meters](studies/tx-meters.md), [0x20 frame contract](studies/panel-frame20.md), [Patched-image H8SX sim](studies/patch-sim.md), [PANEL 01-01 firmware](panel.md) | 2.4 KB of unreferenced legacy code/data (outside the 3.1 KB zero vector pad) and on-radio verification (`bench`). |
| Startup splash, legend & indicator | `PANEL-01-01.tsv` | Rebuilt in C | `cpu` | [PANEL startup](studies/panel-splash.md), [`data/reconstruction.toml`](../data/reconstruction.toml) | Physical radio acceptance, visual rendering/timing, cold-boot recovery. |
| Voltmeter display overlay | `PANEL-01-01.tsv` | Rebuilt in C | `cpu` | [Voltmeter C](studies/voltmeter-c.md), [`c/voltmeter_display.c`](../c/voltmeter_display.c) | Independent on-radio verification (upstream community mod exists in `891flash`). |

### DSP 02-05

| Subsystem | Map files | Stage | Highest evidence | Study / C source | What is still unknown |
| --- | --- | --- | --- | --- | --- |
| Boot table, L2 memory map, ISTP vectors & C674x MMRs | `DSP-02-05/boot.tsv`, `vectors.tsv`, `registers.tsv`, `const-tables.tsv` | Mapped | `manual` / `stock-binary` | [DSP 02-05](dsp.md), [Ghidra & decomp](ghidra-decomp.md#dsp-02-05-boot-table-and-c674x-setup), [`dsp_image.py`](../ft891study/dsp_image.py) | Unreferenced `.cinit` / data padding bytes in `dsp_boot_sec2..7`; on-radio hardware timing (`bench`). |
| SPI1 ADC, INT7 and S-meter readiness | `DSP-02-05/runtime.tsv`, `vectors.tsv`, `ram-bss.tsv`, `ram-buffers.tsv` | Ring, averaging and scope gate checked | `manual` / `cpu` | [SPI1 and INT7](dsp.md#executing-spi1-and-int7) | AGC response, peripheral timing and on-radio readings. |
| McASP0 audio interface | `DSP-02-05/runtime.tsv`, `vectors.tsv`, `drivers.tsv` | Stream setup, reset requests and INT8 status checked | `manual` / `cpu` | [Stream setup](dsp.md#executing-mcasp0-stream-startup), [reset and INT8](dsp.md#executing-mcasp0-reset-and-int8) | DMA completion, clock lock and physical timing. |
| McASP0 audio DMA | `DSP-02-05/drivers.tsv`, `const-tables.tsv`, `ram-bss.tsv`, `vectors.tsv` | Six PaRAM sets, INT5 block selection and output words checked | `manual` / `cpu` | [EDMA and INT5](dsp.md#executing-audio-dma-setup-and-the-int5-prefix), [DMA output and staging handoff](dsp.md#executing-int5-output-and-the-frame-handoff) | Real transfers, interrupt delivery and codec output. |
| INT5 switching, key edges and both audio slots | `DSP-02-05/audio-rx.tsv`, `ram-buffers.tsv`, `ram-bss.tsv`, `tx-cw-dvs.tsv` | Reset dispatch, key edges, mute and 32-sample blocks checked | `cpu` | [TX/RX switch](dsp.md#executing-the-txrx-switch-check), [baseband and dirty flags](dsp.md#executing-baseband-reset-and-tx-oscillator-setup), [IF input](dsp.md#executing-the-int5-key-and-if-input-window), [TX input and fade](dsp.md#executing-the-int5-tx-input-and-fade) | Remaining reset targets and processing of the ready banks. |
| TX passband and three shared AF resets | `DSP-02-05/filters.tsv`, `tx-cw-dvs.tsv`, `audio-rx.tsv`, `ram-buffers.tsv`, `ram-bss.tsv`, `runtime.tsv`, `ram-cinit.tsv` | Setup, per-block dispatch, four-sample cascades, FIR initialization and buffer clears checked | `cpu` | [Setup and AF resets](dsp.md#executing-tx-passband-setup-and-the-shared-af-resets), [per-block selection](dsp.md#executing-tx-passband-selection-per-block), [cascade](dsp.md#executing-the-four-sample-tx-passband-cascade), [UART-driven changes](dsp.md#following-uart-writes-into-the-tx-passband) | Full switch sequence, upstream sample rate and physical response. |
| C runtime, ABI helpers, main loop & codec control | `DSP-02-05/runtime.tsv`, `math-rts.tsv`, `ram-bss.tsv`, `const-tables.tsv` | Mapped; CS4270 writes checked | `stock-binary` / `manual` / `cpu` | [CS4270 startup](dsp.md#executing-the-cs4270-startup-writes) | Codec response, clock timing and actual audio sample rate. |
| MAIN ↔ DSP UART0 protocol & 128-entry register bank | `DSP-02-05/uart-link.tsv`, `vectors.tsv`, `runtime.tsv`, `ram-buffers.tsv` | Mapped; startup gate, INT6 handler, parser and queues executed | `cpu` for [startup](dsp.md#executing-timer2-startup-and-int4), [interrupt handling](dsp.md#executing-the-uart0-interrupt-handler), [command parsing](dsp.md#executing-the-uart0-command-parser), [meter polls with supplied log10](dsp.md#executing-the-two-meter-polls), [write-mask](dsp.md#executing-the-command-table-initializer), [ring initialization](dsp.md#executing-the-uart0-ring-initializer), [replies](dsp.md#executing-uart0-replies) and [receive pops](dsp.md#executing-uart0-receive-pops) | [DSP 02-05](dsp.md), [MAIN DSP protocol](main-dsp-protocol.md) | No processing consumer identified for [slot `0x52`](dsp.md#what-reads-slot-0x52). Actual interrupt delivery and timing remain untested. |
| Two-tier RX audio pipeline, IF filters & demodulators | `DSP-02-05/filters.tsv`, `audio-rx.tsv`, `ram-bss.tsv`, `ram-cinit.tsv`, `ram-buffers.tsv` | Mapped | `stock-binary`; `cpu` for [AGC initialization, reset and command caches](dsp.md#executing-rx-agc-initialization-reset-and-command-caches), the [AGC post-conversion tail](dsp.md#executing-the-epwm1-compare-path), [RX IF and scope init](dsp.md#executing-rx-if-and-scope-initialization), [AF playback window](dsp.md#where-playback-replaces-af-samples), [notch resets and IF bank selection](dsp.md#executing-notch-initialization-and-if-bank-selection) and [cache invalidation](dsp.md#executing-the-rx-mode-change) | [DSP 02-05](dsp.md), [CW WIDTH](studies/cw-width.md) | On-radio `CW → SSB → CW` bench verification (`bench`). |
| TX baseband, CW keying, modulators & DVS NOR flash | `DSP-02-05/tx-cw-dvs.tsv`, `filters.tsv`, `uart-link.tsv`, `ram-bss.tsv`, `ram-cinit.tsv`, `ram-buffers.tsv` | Mapped | `stock-binary`; `cpu` for [CW setup, key edges and shape changes](dsp.md#executing-the-cw-envelope), [baseband and IF setup](dsp.md#executing-baseband-reset-and-tx-oscillator-setup), [modulator dispatch](dsp.md#executing-tx-modulator-dispatch), [32-to-4 baseband filtering](dsp.md#from-32-tx-samples-to-four), [processor setup and compression dispatch](dsp.md#executing-tx-speech-processor-setup-and-dispatch), [three-band TX EQ with supplied division and sine](dsp.md#executing-the-three-band-tx-equalizer), [DVS commands and initial statuses](dsp.md#from-dvs-commands-to-uart-notifications), [erase completion with supplied reads](dsp.md#from-dvs-erase-requests-to-completion), [recording transfers and stops](dsp.md#staging-and-stopping-a-dvs-recording), [TX conversion and dispatch](dsp.md#from-four-tx-floats-to-a-dvs-recording), [RX playback](dsp.md#following-dvs-playback-through-the-rx-hook), [notification repeats](dsp.md#following-dvs-repeats-from-int5-to-uart0) | [DSP 02-05](dsp.md) | Compression, EQ math helpers, later baseband stages, modulator sample loops, FM audio routing, remaining RX DVS dispatch paths and hardware behavior. |
| TI StarterWare peripheral drivers (EDMA3, McASP0, ePWM1, Timer2) | `DSP-02-05/drivers.tsv` | Mapped | `stock-binary`; `cpu` for [EDMA and McASP0](dsp.md#executing-mcasp0-stream-startup), [Timer2 and watchdog calls](dsp.md#executing-timer2-startup-and-int4), [ePWM1 time base](dsp.md#executing-epwm1-time-base-setup), [compares](dsp.md#executing-the-epwm1-compare-path) and [output setup](dsp.md#executing-epwm1-output-setup) | [DSP 02-05](dsp.md) | Exact physical audio sample rate / clock divider ratios on hardware (`bench`). |

## C reconstruction ledger

| Feature / Study | Board | Original C source | Installed vs. stock bytes | Simulation proof | Hardware bench status |
| --- | --- | --- | --- | --- | --- |
| **Voltmeter display** | PANEL 01-01 | [`c/voltmeter_display.c`](../c/voltmeter_display.c) | 206 C bytes + 36 B upstream font + 12 B asm entry (254 B total, byte-identical to community patch) | Host exhaustive (65,536 pairs) + H8 sim at release address | [Community display observed](bench-2026-12-12.md); study build not tested on hardware |
| **CW WIDTH model** | MAIN 01-10 | [`c/cw_width.c`](../c/cw_width.c) | Not installed (behavioral model only) | 20,480 selector + 16,384 request-decision H8 comparisons | Untested on hardware |
| **Front-panel key dispatcher model** | MAIN 01-10 | [`c/key_dispatch.c`](../c/key_dispatch.c) | Not installed (behavioral model only) | 1,091 differential H8SX stock-binary vectors (11 RAM bytes + ordered 14-callee trace) | Untested on hardware |
| **MULTI knob router & idle classifier** | MAIN 01-10 | [`c/multi_knob.c`](../c/multi_knob.c) | Not installed (behavioral model only) | 1,063 differential H8SX stock-binary vectors (33 RAM bytes + steps + ordered callee/45-way switch trace) | Untested on hardware |
| **SPI FRAM driver (`fram_io`)** | MAIN 01-10 | [`c/fram_io.c`](../c/fram_io.c) | Not installed (behavioral model only) | 768 differential H8SX stock-binary vectors (`550 B`, wire-level SPI Mode 3 transcripts, IRQ2/Port F bit preservation, register ABI) | Untested on hardware |
| **Operating-screen toast & menu edit/save (`toast_menu`)** | MAIN 01-10 | [`c/toast_menu.c`](../c/toast_menu.c) | Not installed (behavioral model only) | 529 differential H8SX stock-binary vectors (`3,180 B`, all 45 function IDs & modes + `0x022f6c` hook contract) | Untested on hardware |
| **Downstream key, soft-key & `[CLAR]` dispatch (`key_softkey`)** | MAIN 01-10 | [`c/key_softkey.c`](../c/key_softkey.c) | Not installed (behavioral model only) | 244 differential H8SX stock-binary vectors (`2,150 B`, `[A]`/`[B]`/`[C]`, `[CLAR]` 5 no-ops, F-LIST grid, 6 × 32-key tables) | Untested on hardware |
| **Cross-board TX/RX meter pipeline (`tx_meters`)** | MAIN 01-10 + PANEL 01-01 | [`c/tx_meters.c`](../c/tx_meters.c) | Not installed (behavioral model only) | 420 differential H8SX vectors (110 MAIN `394 B` + 310 PANEL `906 B`, pixel-for-pixel across all 256 levels on pages 2–3) | Untested on hardware |
| **VFO A/B swap & FRAM persistence (`vfo_swap`)** | MAIN 01-10 | [`c/vfo_swap.c`](../c/vfo_swap.c) | Not installed (behavioral model only) | 363 differential H8SX stock-binary vectors (`974 B`, 90-byte swap, bank-0 FRAM invariance, two-sided split/non-split flushes) | Untested on hardware |
| **Menu-item side effects & TX power clamping (`menu_items`)** | MAIN 01-10 | [`c/menu_items.c`](../c/menu_items.c) | Not installed (behavioral model only) | 1,224 differential H8SX stock-binary vectors (`11,718 B`, `04-01`, `11-07`, `16-01`–`16-06`, region tables, effective power, 10 W tuner cap) | Untested on hardware |
| **Cross-board MAIN → PANEL `0x20` frame (`panel_frame20`)** | MAIN 01-10 + PANEL 01-01 | [`c/panel_frame20.c`](../c/panel_frame20.c) | Not installed (behavioral model only) | 144 differential H8SX vectors (96 MAIN `212 B` + 48 PANEL `1,246 B`, diff suppression, 400-byte RX ring wrap, `draw_operating_screen` hook order) | Untested on hardware |
| **VFO loaders, A/B copy & band select (`vfo_band_copy`)** | MAIN 01-10 | [`c/vfo_band_copy.c`](../c/vfo_band_copy.c) | Not installed (behavioral model only) | 176 differential H8SX stock-binary vectors (`964 B`, loaders, 90-byte copiers, A→B/B→A guards, `vfo_select_band` & 2-bit stack cycling) | Untested on hardware |
| **Patched-image H8SX stack simulator (`patch_sim`)** | MAIN 01-10 + PANEL 01-01 | [`ft891study/patchsim.py`](../ft891study/patchsim.py) | Composes stacked `patch.toml` regions onto full 384 KiB images | Synthetic 4-patch H8SX proof + full patched-stock MAIN/PANEL execution (`ER7` stack balance, ordered PANEL draw callbacks, collision checks) | Untested on hardware |
| **PANEL startup display (baseline + `N1RWJ`)** | PANEL 01-01 | [`c/panel_boot_h8.c`](../c/panel_boot_h8.c), [`panel_title_h8.c`](../c/panel_title_h8.c), [`panel_legend_h8.c`](../c/panel_legend_h8.c), [`panel_tiles_h8.c`](../c/panel_tiles_h8.c), [`panel_indicator_h8.c`](../c/panel_indicator_h8.c) | 366 distinct stock executable byte positions replaced across baseline (76 B) + callsign (364 B); 0 added allocation ([`data/reconstruction.toml`](../data/reconstruction.toml)) | Installed execution from finished `.SFL` decodes in H8 sim (364 service records, 70 secondary messages, 2 initialized startups per variant) | Untested on hardware |

## Open bench questions (how FT-891 owners can help)

[December 12 radio tests](bench-2026-12-12.md): The MAIN-only trial found a BAND hold regression. On a later MAIN + PANEL installation, MODE SELECT worked again, CW returned to 300 Hz on screen, and the operator used both meters, Shift favorites and both soft-key pages. Menu 14-01 showed all six Quick Dial choices. These observations do not qualify individual patch files, the C models above, stock map rows or recovery.

See the full staged [Hardware bench verification playbook](bench-playbook.md) for the zero-flash stock baseline, `891flash` recovery check, incremental patch bench order, and `bench` evidence promotion workflow. No firmware modification is needed for our highest-value hardware question:

1. **CW WIDTH across a mode change (receive-only, stock firmware):** Does changing `CW → SSB → CW` on the same band and VFO keep both the displayed CW WIDTH number *and* the actual received audio passband? Follow the 2-minute [receive-only bench card](studies/cw-width.md#receive-only-bench-card--still-open) and share your observations in a GitHub issue.
2. **PANEL startup display (requires hardware recovery plan — not yet tested):** See [Before any hardware testing](studies/panel-splash.md#before-any-hardware-testing--untested-on-a-radio) for what physical observations would be required before considering any custom PANEL build verified on a radio.

## Keeping this page and `data/progress/` honest

- `data/progress/*.toml` snapshots are refreshed at **significant milestones** (such as completing a subsystem or a large naming batch), not on every small map PR, so concurrent PRs do not conflict on snapshot files.
- The evidence table uses live map counts, not snapshot counts. `mise run check` compares it to the map; update it when a row is added, removed or changes evidence.
- `mise run study progress` automatically tells you whether each snapshot matches the current map digest or comes from an earlier milestone. See [Refreshing public progress snapshots](ghidra-decomp.md#refreshing-public-progress-snapshots) for the one-line update command.
