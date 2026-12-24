# FT-891 Virtual Radio Simulator (`sim/`)

Clean-room MIT-licensed C99 H8SX/1653 + TMS320C6746 simulator core and frontends for running user-supplied stock or patched FT-891 **MAIN `01-10`**, **PANEL `01-01`**, and optional **DSP `02-05`** firmware locally (never distributes Yaesu firmware).

## Try it

By default the simulator runs **two H8SX processors** (MAIN and PANEL) with a fast protocol model (`dsp_mock`) for the DSP. Whenever you also supply a decoded DSP `02-05` image (`--dsp <AH065_V0205.dat|dsp.bin>` or `RadioSim(..., dsp_image=...)`), **Tri-MCU mode activates automatically**: `struct ft891_board` attaches the real freestanding C6746 DSP core (`board->dsp`), routes MAIN `SCI2` ↔ DSP `UART0`, `PI7` `DRST` reset, `GP1[12]` TX/RX, `GP0[9]` RX unmute/CW key, and SPI1 S-meter reads directly to the C6746 at its exact 368.64 MHz clock ratio (`368,640` DSP cycles/ms), enables Tier 3 native AOT automatically (unless `--no-aot`), and keeps fail-loudly DVS NOR / EMIFA guards active by default. See [How the radio works](../docs/how-the-radio-works.md).

- **Explore without installing tools:** open the [browser simulator](https://ft891.n1rwj.com/simulator.html) and supply your own December 2022 ZIP. Compare stock and patched controls. No serial port is required. Firmware can be cached in this browser; use a private machine. The separate [Web Flasher](https://ft891.n1rwj.com/flash.html) can access real hardware.
- **Serve locally:** follow [setup](../CONTRIBUTING.md#setup), including `mise run setup`, then run `mise run sim-web`. It builds the verified Pages artifact in `site/dist` and serves <http://127.0.0.1:8892/simulator.html> on loopback. Use `--port` to change the port or `--build` to force a WASM rebuild and writer refresh. Initial setup and new pins need network access; supplying the ZIP does not upload it.
- **Run native tests or the terminal UI:** use the [decoded images](../docs/sources.md#decoding-local-main-panel-and-dsp-images), not the ZIP. From the study root:

```sh
mise run sim-tui --main "$MAIN" --panel "$PANEL"
mise run sim-script --main "$MAIN" --panel "$PANEL" \
  --script sim/script/examples/stock_smoke.sim.toml
# Always-on Tri-MCU (MAIN + PANEL + real C6746 DSP 02-05):
mise run sim-script --main "$MAIN" --panel "$PANEL" --dsp "$DSP_DAT" \
  --script sim/script/examples/stock_smoke.sim.toml
```

Start with stock. To try a shortcut, load Menu Favorites with both of its
shared handlers, Key Bus and Display Bus. The optional FRAM file keeps
virtual settings across runs; choose a new private path, never a real backup.

```sh
mise run sim-tui --main "$MAIN" --panel "$PANEL" \
  --patch site/web/patches/key-bus.patch.json \
  --patch site/web/patches/display-bus.patch.json \
  --patch site/web/patches/menu-favorites.patch.json \
  --fram "$HOME/ft891-private/virtual-fram.bin"
```

### Automatic SWR Sweep

[Try SWR Sweep](https://ft891.n1rwj.com/simulator.html?mods=swr-sweep) or
select **SWR Sweep** on [Mods](https://ft891.n1rwj.com/features.html?mod=swr-sweep)
and choose **Try in simulator**. With the stock ZIP, the browser boots
both virtual radios at 14.200 MHz USB. Only the patched radio has SWEEP.
You can tune before starting. SWEEP uses either simplex VFO, including
CW, and lets MAIN save any pending dial change at the starting frequency.
Press **F** through to **MODS**, select **SWEEP** and press **MULTI** for
one pass. To repeat until stopped, hold MULTI for about a second and release.
Between passes, SWEEP returns to the starting frequency for a receive break.
Press MULTI during a pass or break to freeze the graph. Turn to inspect,
press to start a new pass or tap F to exit. A warning or interruption stops
repeat mode. It won't restart on its own.

The simulator loads the same MAIN and PANEL patches as the builder. On a
fresh boot with Sweep selected, it seeds virtual detector calibration and
models a load at the effective TX frequency, using the reflected slider as
a ceiling. The CAT work record can briefly show a different frequency.
The firmware steps the VFO, requests each transmission, computes the graph
and restores the starting frequency. This tests the controls, not actual RF.
**On hardware, Sweep transmits automatically.** Bench evaluation only.

The same grid also serves
[Operating Profiles](https://ft891.n1rwj.com/simulator.html?mods=profiles)
and [Quick Tune](https://ft891.n1rwj.com/simulator.html?mods=quick-tune).
Turn to **PROFL**, press and release, then turn to a slot. Tap to load or
hold about a second to save. **QTUNE starts the simulated carrier on the
first press**. Watch the SWR bar and the countdown. Press again to stop.
When the display is clear, a brief message explains why the request ended.
Both the simulator and the firmware builder include Display Bus automatically
with Quick Tune or Menu Favorites.

## Architecture

- [`core/`](core/) — Zero-dependency freestanding C99 (`-std=c99 -Wall -Wextra -Werror -pedantic`) so the exact same engine builds natively for macOS/Linux TUI & scripted tests and compiles cleanly to WebAssembly (`wasm32`) for client-side browser demos.
  - [`core/h8sx.h`](core/h8sx.h), [`core/h8sx.c`](core/h8sx.c): H8SX/1653 CPU core (H8/300H base ISA + H8SX short immediates, generalized EAs, mem-to-mem ALU `6a/6b 15/35`, H8SX `01 c0..df` multiply/divide, `MOVA`, `LDM.L`/`STM.L`, `RTS/L`/`RTE/L`, `BRA/S`, `LDC`/`STC` `VBR`/`SBR`, multi-bit shifts, exact `DAA`/`DAS`, Mode 0 & Mode 2 interrupt dispatch).
  - [`core/fram.h`](core/fram.h), [`core/fram.c`](core/fram.c): 32 KiB SPI Mode 3 FRAM bit-banged on MAIN Port F (`PF0=/CS`, `PF1=MOSI`, `PF2=/WP`, `PF3=SCK`, `PF4=MISO`) with power-on marker seeding and buffer load/save.
  - [`core/dsp_mock.h`](core/dsp_mock.h), [`core/dsp_mock.c`](core/dsp_mock.c): Virtual DSP `02-05` responder on MAIN SCI2. It logs and ACKs three-byte commands with `0x06`, applies writes only to the 53 enabled register slots, and answers four one-byte polls (`0xf0`/`0xa1`/`0xa2`/`0xa5`).
  - [`core/ft891_board.h`](core/ft891_board.h), [`core/ft891_board.c`](core/ft891_board.c): Dual- and Tri-MCU virtual FT-891 board wiring MAIN + PANEL H8SX/1653 cores, optional attached `struct ft891_dsp_board *dsp` (pointer-attached so dual-MCU `g_boards[2]` in WASM stays slim and `dsp_mock` remains 100% unchanged when `dsp == NULL`), exact drift-free `368,640` cycles/ms DSP clock pacing, `PI7` (`0xfffba5` bit 7) `DRST` reset, 1 ms TPU0/TPU3 tick timers, H8SX Watchdog Timer telemetry & optional timeout fault detection (`0xffffa4`/`0xffffa6`), MAIN SCI5 ↔ PANEL SCI4 wire link, MAIN SCI2 ↔ real DSP UART0 (with passive telemetry tap) or `dsp_mock`, MAIN SCI4 ↔ CAT UART, MAIN SCI6 ↔ virtual FC-50 external tuner (`IO_PORTI` bit 2, power-on `0xa1` announce, `0xe0`/`0xf0`–`0xf5` opcodes, `0xf1` bypass SWR check, `0xf2` relay SWR matching & 32-slot frequency memory recall), virtual ATAS-120A motorized whip antenna (0–500 mm leadscrew extension driven by RF DAC ch10 `0xff245f` gated on bias-T flag `0xff2054` bit 0, band-dependent sharp 40 m vs. broad 20 m SWR valleys, mechanical `coast_ms` inertia, and `IO_PORTA` `0xffff49` bit 7 overcurrent fault), instant virtual ADC channels (inverting `meter_update_rev_power` calibration scales for dynamic ATAS/FC-50 TX SWR feedback, plus PANEL `AN0` AF gain pot and synthetic HF RF signals on MAIN `AN3` during `scope_sweep_task`), DDS key-beep/CW sidetone frequency decoding (`ft891_board_sidetone_hz()`), front-panel keys/encoders (`VFO`/`MULTI`/`RF-SQL` `enc3`)/LEDs/PTT/CW key & paddle (`IO_PORT2` bits 3/2/6), and PANEL's 160×48 monochrome LCD framebuffer (`0xff24f6`–`0xff28b5`).
  - [`core/ft891_api.h`](core/ft891_api.h), [`core/ft891_api.c`](core/ft891_api.c): Flat C ABI handle wrapper compiled into `libft891sim.{dylib,so}` for Python `ctypes` and native frontends, including lazy Tri-MCU DSP attachment (`ft891_sim_load_dsp_bin`/`dat`, automatic Tier 3 AOT with `--no-aot` opt-out, PCM RX/TX audio ring callbacks, `ft891_sim_get_dsp_rt_status`, and snapshot pointer scrubbing).
  - [`core/c674x.h`](core/c674x.h), [`core/c674x.c`](core/c674x.c): Freestanding MIT C99 TMS320C674x CPU core (32-bit VLIW & C64x+ 16-bit compact `CPKT` execute packets, halfword-indexed pre-decoded packet cache with dirty-page invalidation on L2 writes, cycle-accurate E1–E10 writeback ring with `wb_mask` and E1 direct commit bypass, 6-slot branch delay queue + `B IRP`/`B NRP`, `DINT`/`RINT`, `MVC` with `CSR.GIE` ↔ `TSR.GIE` mirroring, cached flattened `SPLOOP`/`SPLOOPD`/`SPLOOPW` loop buffer, O(1) `NOP`/`IDLE` skipping, AMR circular addressing, IEEE-754 SP/DP floating point, and `c674x_run_cycles()` batch dispatch). Compiles cleanly for host C99 and `wasm32-freestanding`.
  - [`core/c674x_aot.h`](core/c674x_aot.h), [`core/c674x_aot.c`](core/c674x_aot.c): Clean-room Tier 3 static AOT C674x-to-C99 accelerator plugged cleanly behind `c674x_run_cycles()`. Discovers reachable L2 execute packets, superblocks, hot leaf stubs, and `SPLOOP`/`SPLOOPD`/`SPLOOPW` kernels; compiles freestanding C99 shards in parallel into a SHA-256-keyed local shared-library cache (`.dylib`/`.so`/`.dll`) using a PID-scoped scratch directory with atomic final rename; guards L2 self-modifying writes at exact halfword granularity behind a 512-byte page pre-filter; falls back seamlessly to the interpreter for uncompiled PCs, `AMR != 0`, non-default FP rounding modes, or dirty code pages; and compiles to a zero-dependency no-op stub on `__wasm__`.
  - [`core/ft891_dsp_board.h`](core/ft891_dsp_board.h), [`core/ft891_dsp_board.c`](core/ft891_dsp_board.c): Freestanding FT-891 TMS320C6746 DSP peripheral board porting `PDCCMD` Supervisor privilege enforcement & `MEGPD` sleep accounting, C64x+ `INTC`, `PLLC0`, `PSC0`/`PSC1`, `GPIO` TX/RX pin toggle & `GP1[0..1]` hardware load-pin duty-cycle accounting, `ePWM1`, `Timer64P2`, `McASP0` + `EDMA3CC` 3 kHz (96 kHz stereo 24-bit PCM) ping-pong audio with freestanding RX/TX audio callbacks, dynamic `SPI1`/`ADC101S021` timing, `UART0` FIFOs with cycle-accurate timed command injection, strict 368.64 MHz per-`INT5` (`122,880` cycles) and per-4 ms AF-frame (`1,474,560` cycles) CPU-budget profiling, and fail-loudly DVS NOR flash guards (`EMIFA` `0x60000000`–`0x68FFFFFF`, stock DVS NOR writer entrypoints `0x1180ac34`/`0x1180ab28`/`0x1180aa78`, and unexpected writes to `dsp_dvs_state` `0x11833300`–`0x11833327`).
- [`c674x_run.c`](c674x_run.c) — Native zero-Java CLI runner for the FT-891 DSP system emulator (invoked by `tools/check_dsp_sys_emu.py`, emitting structured JSON metrics plus `profile`, `dvs_flash_guard`, and `timed_cmds_injected`). Supports `--aot`/`--no-aot`, `--aot-cache-dir`, `--aot-cc`, `--aot-verbose`, RIFF WAV audio injection/capture (`--wav-in` supporting PCM16/24/32 and IEEE float32 mono/stereo at 8–96 kHz resampled cleanly to native 96 kHz McASP0 RX slots while unmuting `GP0[9]`, `--wav-out` capturing 96 kHz McASP0 TX AF audio at `--wav-bits 16|24`, default `16`, plus optional `--wav-out-stereo`), repeatable `--cmd <ms>:<hex>` timed UART0 DSP command injection (for mid-stream DNR/DNF/WIDTH/APF/mode changes), `--fail-on-overrun` (`--budget-fail`) to exit non-zero on any `audio_frame`/`INT5`/`4 ms` CPU-budget overrun, and `--allow-dvs-flash` to opt out of default DVS flash guards for explicit DVS tests (the SBL region `0x60000000`–`0x6017FFFF` stays permanently protected).
- [`tui/ft891_tui.py`](tui/ft891_tui.py) + [`ft891study/radiosim.py`](../ft891study/radiosim.py) — Interactive terminal FT-891 simulator (`mise run sim-tui`) rendering PANEL's 160×48 monochrome LCD with Unicode half-blocks (160×24) or compact Braille (80×12), live RX/TX LEDs, DSP `02-05` + WDT/FC-50 telemetry, adjustable S-meter/VDD/AF/FWD/REV sliders, CW dot/dash & virtual FC-50 toggles, RF/SQL `enc3` steps, CAT command prompt, FRAM persistence, and latchable hold keys for chorded combos (`[F]+[A]`, `[F]+[CLAR]`, `[F]+MULTI`).
- [`script/examples/`](script/examples/) + [`ft891study/scriptsim.py`](../ft891study/scriptsim.py) — Declarative `.sim.toml` multi-tick test runner (`mise run sim-script`) supporting both dual-MCU and Tri-MCU (`--dsp`, `--no-aot`, `--dsp-wav-in`, `--dsp-wav-out`, `--dsp-wav-bits`, `--dsp-wav-out-stereo`, `--dsp-fail-on-overrun`, `--allow-dvs-flash`) runs so any patch repo can script boot, key taps/holds/chords, dial/MULTI/RF-SQL turns, AF pot, PTT TX, CW key/paddle, virtual FC-50 tuner, WDT timeout checks, meter changes, CAT queries, power-cycles, FRAM/LCD snapshots, and RAM/FRAM/DSP/`assert_dsp_rt`/WDT/FC-50/LED/LCD region assertions.
- **Browser storage:** The simulator and Web Flasher share verified stock MAIN and PANEL, plus optional DSP. Forgetting those files leaves radio backup history alone. Web Flasher never selects a historical backup on a fresh visit. Keep both backup passes and the original Yaesu ZIP offline. Generated ZIPs are download-only. Clearing site data or browser eviction can remove everything. Virtual settings and custom inputs are not restored.
- [Astro pages](../site/src/pages/) — [overview](../site/src/pages/index.astro), [catalog](../site/src/pages/features.astro), [simulator](../site/src/pages/simulator.astro), [version decoder](../site/src/pages/decoder.astro) and [flasher](../site/src/pages/flash.astro). The [WASM bridge](wasm/wasm_api.c) + [C674x WASM JIT bridge](wasm/wasm_dsp_jit_bridge.c) + [`site/web/c674x_wasm_jit.js`](../site/web/c674x_wasm_jit.js) expose the same core as the native library (using `#ifdef __wasm__` slim `c674x_pkt_cache` tables so `sizeof(ft891_dsp_board)` drops to 1.52 MiB, `-Wl,--export-table` for direct `__indirect_function_table` JIT installation with zero JS boundary crossings, and a 26-byte `WebAssembly.validate()` tail-call probe that falls back gracefully to the C99 interpreter on older browsers). Each comparison has two independent radios. For a shared setup use `?preset=` or `?mods=`; custom patches and private images are not conveyed by a link.
- [Patch selection](../site/web/catalog.js) and [validation](../site/web/patcher.js) — public [bundled builds](../site/web/patches/) from the patch repo, community patches from the selected 891flash fork and optional local JSON. See [sync instructions](../CONTRIBUTING.md#keeping-the-docs-in-sync), [build identity](../docs/build-version-spec.md) and [Pages build](../.github/workflows/pages.yml).
- [`tools/h8sx_elf_run.c`](tools/h8sx_elf_run.c) — Drop-in `h8300-elf-run --h8300sx`-compatible ELF runner built on `sim/core/h8sx.c`, with an opt-in per-instance execution observer (`--observe WATCHES --events EVENTS`), allowing every existing H8SX differential harness in this repo to validate the MIT C99 CPU core directly against real stock firmware slices.
- [`tests/h8sx_test.c`](tests/h8sx_test.c), [`tests/board_test.c`](tests/board_test.c), [`tests/c674x_test.c`](tests/c674x_test.c), [`tests/c674x_aot_test.c`](tests/c674x_aot_test.c), [`tests/test_elf_observer.py`](../tests/test_elf_observer.py), [`tests/test_dsp_sys_emu.py`](../tests/test_dsp_sys_emu.py), [`tests/test_radiosim.py`](../tests/test_radiosim.py), [`tests/test_scriptsim.py`](../tests/test_scriptsim.py), [`tests/test_wasm_web.py`](../tests/test_wasm_web.py), [`site/web/test_wasm.mjs`](../site/web/test_wasm.mjs) — Offline host & Node.js WASM unit tests (run automatically in `mise run check`, zero firmware required).
- **Rust simulator backend (default; `FT891_SIM_BACKEND=rust`)**: `ft891study.radiosim`, `ft891study.elfsim`, `tools/check_dsp_sys_emu.py`, `tools/check-dsp-routines.ts`, and `sim/wasm/build_wasm.sh` default to the pinned Rust workspace [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim) recorded in [`data/ft891-sim.toml`](../data/ft891-sim.toml) (using `FT891_SIM_DIR`, sibling `../ft891-sim`, or a cached checkout under `${XDG_CACHE_HOME:-~/.cache}/ft891-sim/<rev>`). Set `FT891_SIM_BACKEND=c` temporarily to fall back to the frozen in-tree C99 sources.

## Stock operating scenarios

Repeat `--script` in the same invocation to run several examples. Each starts
with its own factory FRAM and key assignments. These are reproducible operator
paths, not survey results, physical timing tests or measurements of RF/audio.

| Scenario | Cross-check |
| --- | --- |
| [Quick split and transmit watch](script/examples/stock_ssb_split.sim.toml) | Assign TXW to B, tune while held, then check both VFOs and swap back. |
| [SSB tuning and filtering](script/examples/stock_ssb_filters.sim.toml) | Compare FAST and normal dial steps, NAR and MULTI DNR changes with CAT and DSP traffic. |
| [DATA memory](script/examples/stock_data_memory.sim.toml) | Save a channel, power-cycle on USB, recall the data channel and return to the voice VFO. |

### SWR detector inputs vs meter readings

Run `python -m sim.tests.verify_swr_samples /path/to/decoded` with verified
stock MAIN and PANEL. The [meter study](../docs/studies/tx-meters.md#when-a-zero-is-not-a-match)
shows why neither CAT nor the LCD bar can validate a sweep sample.

### Requested mode vs DSP mode

Run `python -m sim.tests.verify_mode_selection /path/to/decoded` with verified
stock MAIN and PANEL. On a plain VFO with SSB BFO set to AUTO, CAT can
report USB on 7 MHz while MAIN requests LSB from DSP. The 5–5.5 MHz USB
exception excludes the upper endpoint and does not apply to CW AUTO.
Even without a sideband choice, AM and FM both produced RX code 5 with
distinct width commands in these runs. Read `rx_mode_name` as a label
for the raw DSP code, not the operator's selected mode or proof of audio
routing.

## Did MAIN send a new DSP command?

Use [the CW WIDTH round trip](script/examples/cw_width_return.sim.toml) with
`sim-script`. Unlike `assert_dsp.saw_op` (any recent occurrence), a named
`snapshot_dsp` marks the start of a window. `assert_dsp_commands` takes
`since` (the name), `ops` (three-byte command IDs) and `equals` (the **exact**
ordered list of matching [opcode, argument] pairs, including duplicates).
Use `equals = []` to check for no writes. Polls are not recorded. A reset
invalidates snapshots, and losing **any** of the window from the 64-command
ring fails the check even if all retained commands match. This tests traffic,
not whether the DSP uses an argument or how it sounds.

The responder models an available link. It logs and ACKs all full commands,
but only the 53 writable slots in the [DSP 02-05 register bank](../docs/dsp.md)
accept payloads. This is a different count from the 54 known MAIN requests,
which include polls and ignored writes. The mock does not run the startup
countdown, reproduce all register defaults or process audio.

### RX filter prediction

`RadioSim.dsp_summary()` and `assert_dsp` expose the model's selected
`rx_width_op` and `rx_width_code` (both unknown until a valid mode and
width arrive). Check the predicted count with `rx_rebuilds` in an
`assert_dsp_commands` window. A mode change invalidates the incoming
cache even when two modes share a width register. A duplicate write to
the active width does not. The [CW example](script/examples/cw_width_return.sim.toml)
therefore predicts two rebuilds but observes **no** fresh CW width command.

This is the [DSP 02-05 RX IF decision](../docs/dsp.md) evaluated once per
mode/width command, not per audio block. It follows the RX register bank
even while transmitting. It does not infer a missing width from the front
panel mode, schedule the C674x, calculate coefficients or measure sound.

### Stock CAT menu configuration

The [stock CAT menu study](../docs/studies/preset-menu-cat.md) covers the
151 eligible `EX` Reads, wire shapes, and the opt-in production registry
change/read-back/restore suite. It uses decoded stock MAIN and PANEL with fresh
virtual FRAM, not a serial port.

## Timing and hardware limits

For [MAIN mode selection](../docs/main-rf-tx.md#am-and-fm-selection-on-port-d),
use `RadioSim.main_io_shadow(addr)` to inspect the stored byte in either
MAIN I/O bank without a bus read. It returns zero outside those banks for
valid 24-bit addresses. This is not a pin sample: a peripheral such as SCI
can maintain separate state that the backing byte does not reflect.

Both MCUs map 40 KiB of RAM (0xff2000–0xffbfff) and count rejected ROM and unmapped byte writes in `invalid_writes`. The flat ELF harness remains permissive for synthetic linker layouts; `--strict` accepts writes only to board RAM and I/O, `--stack-floor ADDR` checks ER7 after stack initialization, and `--watch-cycles-int N` traps on instruction count `N` (not hardware cycles).

## ELF execution observer protocol (v1)

`h8sx_elf_run` supports an opt-in, per-instance execution observer implemented inside `sim/core/h8sx.{c,h}` (compiled out of `ft891sim.wasm` via `#if !defined(__wasm__)`):

```sh
h8sx_elf_run --h8300sx --strict --stack-floor 0xffbf00 \
  --observe watches.txt --events events.ndjson program.elf
```

Pass `--observe WATCHES` and `--events EVENTS` together, or pass neither; specifying only one or any malformed watch directive exits with status `2` before execution. Legacy guest `stdout`, exit codes, `--strict`, `--stack-floor`, `--watch-pc-int`, and `--watch-cycles-int` behave identically whether observation is enabled or disabled. The observer never rereads MMIO, suppresses a write, or alters the emulated schedule, and attributes every access to the instruction-start PC (including instructions inside a `BRA/S` delay slot). Multi-byte accesses check every touched 24-bit byte against watched ranges and emit a single event without double-counting 16-bit or 8-bit fallback operations. Data watches never match instruction fetches, vector reads, or exception-frame pushes/pops.

### Watch file (`WATCHES`)

Line-oriented UTF-8/ASCII text (`#` starts a comment; blank lines are ignored; at most `256` rules):

- `version 1` — **required** once; any other version fails with exit `2`.
- `board <elf|main|panel>` — optional board tag written into output records (default `elf`).
- `max_events <N>` — optional hard cap on emitted event records (`0`–`1048576`, default `65536`). Events past the cap are counted in `dropped` rather than buffered unboundedly.
- `watch origin <read|write|rw|vector|exc> <lo> <hi>` — match accesses executed when the instruction-start PC is in the 24-bit half-open range `[lo, hi)` (`0 <= lo < hi <= 0x1000000`).
- `watch dest <read|write|rw|vector|exc> <lo> <hi>` — match accesses touching any byte in `[lo, hi)`, regardless of executing PC.
- `watch control all` — match all control edges (`call`, `return`, `jump` including `JMP` and taken `BRA`/`Bcc`, `bra_s`, `trap`, `irq`, `rte`, `syscall`).
- `watch control range <lo> <hi>` — match `call`, `return`, `JMP`, `bra_s`, `trap`, `irq`, `rte`, and `syscall` edges whose `pc` or `to_pc` lies in `[lo, hi)`, plus taken `BRA`/`Bcc` transfers crossing `[lo, hi)` (omitting intra-range `BRA`/`Bcc` loops).

### Event stream (`EVENTS`)

Newline-delimited JSON (NDJSON) with three record types (all addresses, register values, and counts are unsigned integers):

1. **Header (first line):** `{"type":"header","version":1,"board":"...","limits":{"max_events":...,"max_rules":256,"insn_limit":...},"rule_count":...,"entry":...}`
2. **Events (chronological):**
   - Memory access (`kind` in `data_read`, `data_write`, `vector_read`, `exc_read`, `exc_write`): `board`, `seq`, `insn`, `pc`, `kind`, `addr`, `width` (`1`/`2`/`4`), `value`, `delay_slot`.
   - Control edge (`kind` in `call`, `return`, `jump`, `bra_s`, `trap`, `irq`, `rte`, `syscall`): `board`, `seq`, `insn`, `pc`, `kind`, `to_pc`, `er` (`[er0..er7]`), `sp`, `ccr`, `exr`, `delay_slot`, plus `ret_pc` (`call`/`trap`), `delay_pc` (`bra_s`), `vector` (`trap`/`irq`), `priority` (`irq`), or `fd` (`syscall`).
3. **Summary (last line, written on normal and abnormal stops):** `{"type":"summary","version":1,"board":"...","completed":true|false,"stop_reason":"sleep|watch_pc|watch_cycles|strict_write|stack_floor|fault|insn_limit","exit_code":...,"insns":...,"cycles":...,"events_emitted":...,"events_matched":...,"dropped":...,"overflow":true|false,"final_pc":...}`

Consumers should treat missing headers/summaries, unsupported `version`, `completed: false`, or `overflow: true` (`dropped > 0`) as failure.

### Native dual-MCU & FRAM observation (`ft891_api` / `RadioSim`)

The same per-instance `h8sx_observer` core is exposed natively on `struct ft891_sim` (`ft891_sim_observer_enable`, `ft891_sim_observer_drain`, `ft891_sim_observer_status`, `ft891_sim_observer_disable`) and `ft891study.radiosim.RadioSim` (`enable_observer`, `drain_observer_events`, `observer_status`, `disable_observer`), still compiled out of `ft891sim.wasm`.

- **Coverage:** Observes both MAIN and PANEL across `ft891_board_step_ms` and direct IRQ service steps (`service_pending_timers` and `sci_try_irq`), plus optional decoded SPI Mode 3 FRAM transactions (`observe_fram=True`) at `sim/core/fram.c` (blocked attempts, committed bytes, initiator PC, and partial/ambiguous incomplete transactions). All filtering and buffering stay in C with no per-instruction Python callback.
- **Error separation:** `ft891_sim_step_ms` returns `0` on success, `-1` on CPU fault (`SimFaultError`), and `-2` on observer overflow/incomplete coverage (`SimObserverError`).
- **Cold-boot & snapshot safety:** Observation must attach from cold boot before any `step_ms` or `restore`. `ft891_sim_snapshot` scrubs all host bus and observer pointers so cached snapshots remain portable; `ft891_sim_restore` rejects restores into an active observed session (`-2` / `SimObserverError`).
- **Generic execution tracker:** `ft891study/simobserver.py` (`BoardExecutionTracker`) tracks per-board dynamic invocations, permitted tail transfers, non-inherited callee permissions, foreground right suspension/restoration across IRQs/traps (`fg_insn` excludes IRQ work while stack headroom includes it), ISR guards for foreground-only services, and FRAM transaction completeness without embedding patch-specific policy.

The board budgets 16 × 691 instructions/ms per CPU at stock `SCKCR = 0x0010` (`Iφ = ×4`, `Pφ = ×2 = 22.1184 MHz`, `Bφ = ×4`; roughly two clocks per instruction, **not** cycle accurate). Writing `SCKCR` (`0xfffdc4`–`0xfffdc5`) scales each MCU's per-slice instruction budget by `ICK[2:0]`, enforces the H8SX/1658R `Iφ ≥ Pφ` and `Iφ ≥ Bφ` clamping rules, and scales `Pφ`-clocked WDT, TPU 1 ms ticks, and TPU3 sidetone pitch accordingly. `MSTPCRA`/`MSTPCRB`/`MSTPCRC` (`0xfffdc8`–`0xfffdcd`) gate TPU0–5 (`MSTPA0`), A/D (`MSTPA3`), D/A (`MSTPA5`), TMR0–7 (`MSTPA8`/`MSTPA9`/`MSTPC12`/`MSTPC13`), and SCI2/SCI4/SCI5/SCI6 (`MSTPB10`/`MSTPB12`/`MSTPC15`/`MSTPC14`): stopped modules return `0` on register reads, ignore writes, and halt ticks/transfers/conversions until cleared. WDT time advances independently within each slice, accounting for reloads using [TCSR.CKS](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual#page=584) and TCNT. With 0x26 and TCNT zero, 256 × 32768 clocks take 379.26 ms: the simulator stops with `H8SX_FAULT_WDT` at tick 380 instead of executing WOVI recovery. A positive timeout overrides that deadline; zero restores hardware timing.

For low-power and foldback tests inject a forward ADC sample below 10 with `set_meters`. ATAS and FC-50 now use that sample even at zero. This is a test input, not a calibrated watts-to-ADC or ALC model. FRAM models MAIN's three-phase unlock/write/relock sequence: /WP must be high for writes, BP applies per byte and ending WRITE consumes WEL, not ending the combined WREN/unlock phase.

## Verification status

- **Offline CI (`mise run check`):** Host unit tests covering ALU/flags, all 10,000 BCD pairs of `DAA`, multiply/divide/shifts/bit-ops, H8SX extensions (`01 7d`, `01 78`, `6a/6b 15/35`, `6a 30/38`, `79 74`, `7a 74`, `78 90 6b`, `03 8x`, `01 c0..df`, `MOVA`, `RTS/L`, `RTE/L`, `BRA/S`), Mode 0/Mode 2 IRQ entry & return, SPI Mode 3 FRAM, virtual DSP `02-05` responder, and a synthetic dual-MCU integration boot test.
- **With private firmware:** [H8SX comparisons](../tests/h8/README.md) exercise isolated routines. The optional [CI acceptance job](../.github/workflows/check.yml) instead runs stock and selected patched firmware, including the [stock](script/examples/stock_smoke.sim.toml) and [bundled stack](script/examples/bundled_stack_smoke.sim.toml) scripts. Use the [patch repo](https://github.com/rwjblue/ft-891-patches) for per-feature acceptance suites. These are simulator observations, not physical radio tests.
