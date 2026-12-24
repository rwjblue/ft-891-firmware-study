# DSP 02-05 firmware architecture, peripherals and UART0 protocol

The FT-891's **DSP `02-05`** image (`AH065_V0205.dat`, decoded 256 KiB L2 RAM image `AH065_V0205.bin`, SHA-256 `158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba`) runs on a **Texas Instruments TMS320C6746** DSP loaded into internal L2 SRAM at `0x11800000`–`0x1183ffff`. Unless marked `cpu`, the firmware findings below are `stock-binary` verified against the decoded L2 image and TI hardware documentation (`manual`); **none of the DSP routines below have been modified or bench-tested on a physical radio (`bench`)**.

## Boot, C runtime and main loop (`data/map/DSP-02-05/runtime.tsv`)

- **Entry & C runtime (`stock-binary` overview):** The TI boot-table entry point `dsp_entry_c_int00` (`0x11816f00`) initializes the stack pointer `B15` (`0x11835d20` after 8-byte alignment), the constant near-data pointer **`B14` (`dsp_near_data_base`, `0x11835d28`)**, and floating-point control registers `FADCR`/`FMCR = 0`. It then calls `dsp_auto_init` (`0x118164e0`) to unpack `.cinit` records from `dsp_boot_sec5` (`0x11817400`) and invokes `dsp_args_main` (`0x11817100`) → **`dsp_main` (`0x11815000`)**.
  Only if `dsp_main` returns does startup fall back to `dsp_exit` (`0x118165c0`).
  With the [reconstructed `.cinit` defaults](#l2-farbss-buffers-cinit-tables-and-const-data-ram-bufferstsv-ram-cinittsv-const-tablestsv),
  `dsp_exit` tests the null cleanup and destructor pointers but calls neither.
  The atexit word is a sentinel, not a callback target; changing it alone
  would not enable the guarded transfer. The separate lock and unlock cells
  initially point to the same return-only routine. The default path reaches
  a software loop via `c6xabi_abort`; this is not a proven hardware halt.
  These are initialized defaults, not observations of later RAM or of
  `dsp_exit` execution. The [abort and halt probes](#executing-the-standalone-abort-and-halt-entries)
  enter those routines directly.
- **Compiler & DSP helpers:** The DSP 02-05 `cpkt.3` call index has five routines with at least ten distinct callers (counts are static, not runtime call frequencies): TI CGT `-ms` out-of-line prolog/epilog helpers `c6xabi_push_rts` (`0x11817380`, 45 callers via `CALLP ..., A3`, returns via `B.S2 A3`) and `c6xabi_pop_rts` (`0x11817360`, 44 callers / 44 sites), the shared 2nd-order floating-point biquad kernel `dsp_biquad_iir_section` (`0x11811aa8`, 25 callers / 139 sites), `dsp_memset` (`0x11816780`, 14 callers / 18 sites), and `c6xabi_divf` (`0x11816fe0`, 12 callers / 26 sites) alongside `c6xabi_fixfi` (`0x11816e00`), `c6xabi_modff` (`0x11816f80`), `dsp_memcpy` (`0x11816c20`), and the circular-buffer FIR initializer `dsp_fir_init` (`0x11814b20`) and [two FIR steps](#executing-the-shared-fir-steps).
- **Linear addressing & constant `DP`:** Zero instructions in `DSP-02-05` write `AMR` (keeping hardware reset `AMR = 0`, linear addressing across `A4..A7`/`B4..B7`), and `dsp_entry_c_int00` is the sole initialization of `B14 = 0x11835d28`.
- **Main loop (`dsp_main`, `0x11815000`):** Initializes PSC1, INTC/ISTP ([`dsp_intc_init`](#executing-uart0-startup-and-int6-routing) `0x11815d84`), PLLC0 (`dsp_pllc0_init` `0x11814258`, `PLLM = 0x27`), PINMUX/GPIO (`dsp_pinmux_gpio_init` `0x11816860`), EMIFA (`0x68000004`/`0x68000010`), the [CS4270 audio codec](#executing-the-cs4270-startup-writes) (`dsp_codec_spi_init` `0x11812a0c`, bit-banging seven 24-bit words from `0x1181eb08` over GPIO0/1 bits 5..7 with `dsp_codec_spi_delay` `0x11812780`), McASP0/PSC (`dsp_mcasp0_psc_init` `0x1180f810`), Timer64P2 (`dsp_timer2_init` `0x11812d68`), ePWM1 (`dsp_epwm1_init` `0x11814e84`), SPI1 (`dsp_spi1_init` `0x1181306c`), UART0 (`dsp_uart0_setup` `0x11817200`), all DSP signal-processing modules ([`dsp_audio_pipeline_init`](#executing-the-audio-initializer-clear-prefix) `0x11804800`, `dsp_af_chain_init` `0x118119a0`, `dsp_rx_demod_init` `0x11813440`, `dsp_rx_if_filter_init` `0x11803a0c`, etc.), and `dsp_mcasp0_edma_start` (`0x1180f9c0`), then loops forever calling:
  1. `dsp_uart0_cmd_task` (`0x1180eb20`) — MAIN ↔ DSP UART0 command/poll parser and async notification sender.
  2. `dsp_main_process_task` (`0x11804a84`) — [checks the audio frame flag](#executing-the-rx-frame-handoff) before processing.

### Executing the first startup redirect

The `core` shard enters the TI boot-table entry `dsp_entry_c_int00`
(`0x11816f00`) directly on [authenticated DSP `02-05` stock](../data/stock-2022-12.toml)
with the [`cpkt.10` model](ghidra-decomp.md#pinned-ghidra-toolchain) (`cpu`).
The probe seeds the registers and starts with a drained pipeline, linear
addressing, zero floating-point control registers, and no active loop or
interrupt intervention. Those are fixture assumptions, not loader or reset
state.

The [TypeScript checker](../tools/dsp/startup-first-redirect.ts) checks all
16 advances (14 issues and two stepped idles), including the writes that
align `B15` and set `B14`, the two same-value control writes to `FADCR` and
`FMCR`, the captured `B4` branch operand, and the `B3` link computation.
The final `A4` write precedes consumption of the captured operand and the
PC redirect to `0x118164e0`. The frame stops there, before either the target
or the sequential successor issues. The [stock catalog](../data/dsp-reports.toml)
requires a 1,104-byte `startup-first-redirect` report with zero synthetic
entries and one stock entry. The [synthetic tests](../tests/dsp/startup-first-redirect.test.ts)
separately check the issue-image identities and reject substituted operands
and out-of-order effects.

This checks only the prepared entry through its first redirect. It does not
execute `dsp_auto_init` or any continuation, establish loader or reset
behavior, verify full boot, or test a radio.

### Executing the no-argv runtime handoff

The `core` shard enters `dsp_args_main` (`0x11817100`) directly on
[authenticated DSP `02-05` stock](../data/stock-2022-12.toml) with the
[`cpkt.8` model](ghidra-decomp.md#pinned-ghidra-toolchain) (`cpu`). Both
no-argv entries start drained, with different register seeds and a
fixture-owned instruction window. The branch samples the original `B5`
value; the five original delay packets still issue. The probe checks
that the load uses the captured `A3` and `!B0` predicate: its guarded read
and delayed result write are suppressed in both trials. Neither trial
performs a data read or write.

The [checker](../tools/dsp/args-main.ts) verifies all nine advances and
ordered effects. `A4` and `B4` finish at zero, and the last delay packet
must actually write `B4` before the executor consumes the branch operand
and redirects to `dsp_main` (`0x11815000`). The frame stops at that
redirect, before either the target or the sequential successor issues.
The [stock catalog](../data/dsp-reports.toml) requires a 2,332-byte
`args-main` report with zero synthetic entries and two stock entries.
This covers only the modeled direct-entry window, not boot, a caller,
argv processing, target execution, continuation or radio hardware.

### Executing the startup interrupt window

**`dsp_main` clears global interrupt enable after the controller call and
forces it on before the command loop.** The second write does not restore
an earlier value. The [stock probe](#executing-the-command-table-initializer)
runs the caller from `0x11815000` to the second command dispatch (`cpu`).
The [stock report catalog](../data/dsp-reports.toml) sends the `core`
shard's 15,352-byte `startup-interrupts` report to the
[TypeScript checker](../tools/dsp/startup-interrupts.ts). It checks links,
control writes and memory accesses with two scratch-register seeds and all
four combinations of CSR.GIE (bit 0) and CSR.PGIE (bit 1). The
[synthetic tests](../tests/dsp/startup-interrupts.test.ts) pin the order,
boundaries and bytes of all 11 records and reject changes to control
state, dispatch links and PLL events.

| Caller site | Observation |
| --- | --- |
| `0x11815018` → `0x11815020` | The [controller](#executing-uart0-startup-and-int6-routing) call links back to the disable packet. The same address labels idle cycles **before** controller entry. Only after return does DINT write TSR and clear CSR.GIE. |
| `0x11815028` → `0x11815040` | PLLC0 setup receives GIE clear. With CSR-preserving substitutes, UART0 setup (`0x118150d0`) and [stream startup](#executing-mcasp0-stream-startup) (`0x11815124`) also enter with it clear. |
| `0x11815150`–`0x11815158` | After the last initializer returns to `0x11815134`, the caller reads **current** CSR into B0, sets bit 0 and writes it back. Other CSR bits, including PGIE, survive both caller writes. |
| `0x11815160` → `0x11815164` → `0x11815168` | Command and process dispatches see GIE set. The branch at `0x11815170` leads back to command dispatch. |

The probe checks actual control destinations even on same-value writes.
In the pinned processor model, DINT moves **TSR's own** low bit into bit 1
and clears bit 0. That is not a save into CSR.PGIE. The caller does not
write IER (NMI enable or individual interrupt masks), ISTP, ICR or IFR.
The first dispatch links through A3, the rest through B3. Return substitutes
stand in for the save helper, controller, UART, stream, loop tasks and other
omitted bodies. Two extra cases let the SPI substitute set GIE before UART0,
then replace CSR at the last initializer with `0x24000002` or `0x24000003`.
Both yield `0x24000003`. This tests the caller, not uninterrupted masking.

**PLLC0 boundary.** The packet scheduler cannot nest `CALLP`. In two windows
the probe runs `dsp_pllc0_init` (`0x11814258`) separately on the live state; a third,
isolated control enters with GIE set. With zero-initialized register inputs
and two ready status reads, setup writes `PLLM = 0x27` and calls
`dsp_pllc0_delay` (`0x11814200`) with 2, 300, 40 and 300. The helper
decrements a stack counter through −1 and returns via A2. The loop transiently changes TSR
bit 14. Neither routine writes CSR. Setup returns through saved A16, not B3.
The probe allows two idle advances for the final store with no observer,
then supplies B3 only for the caller's return substitute. This is not a
reset-to-loop run, a clock or delay measurement, or evidence of peripheral
behavior, interrupt delivery or audio on hardware.

### Executing the standalone abort and halt entries

On DSP `02-05` [stock](../data/stock-2022-12.toml), `c6xabi_abort`
(`0x118173e0`) issues a standalone NOP and falls through to `c6xabi_halt`
(`0x118173e4`); it does not branch to it. The halt packet is a standalone
unconditional delayed self-branch.

The `core` probe starts each entry directly from a drained pipeline with
two distinct seeds per entry. The two abort trials step both the NOP and
the next halt issue. Each separate halt trial steps issues at advances 0,
6 and 12, completing two recurrences to the same compiled issue state.
Each recurrence has five idle advances; a repeated address alone is not
evidence of another issue. The probe checks exact compile ranges and
preservation of seeded data, link, control and stack-guard state.

The [TypeScript checker](../tools/dsp/abort-halt.ts) validates the complete
3,644-byte report: two abort entries, two halt entries and four halt
recurrences (`cpu`). This is finite, direct-entry evidence in the pinned
`cpkt.3` model. It does not verify unbounded execution, hardware halt,
caller behavior or `dsp_exit`.

### Executing `dsp_auto_init` and `dsp_exit` in C99 `c674x`

The standalone Rust isolated-routine runner (`c674x-call` in [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim)) and TypeScript verifier ([`tools/check-dsp-routines.ts`](../tools/check-dsp-routines.ts)) execute `dsp_auto_init` (`0x118164e0`) and `dsp_exit` (`0x118165c0`) directly on [authenticated DSP `02-05` stock](../data/stock-2022-12.toml) (`cpu`):

- **`dsp_auto_init` (`0x118164e0`):**
  - Entering with TI's no-`.cinit` sentinel `A4 = 0xffffffff` or a zero-length terminator returns cleanly to `B3` with `B15` unchanged and zero `.cinit` copies.
  - Entering with `A4 = 0x11817400` (`dsp_boot_sec5`) unpacks all **152 `.cinit` records (12,266 bytes)** into L2 RAM in 7,993 cycles, restores `B15`, and returns cleanly to `B3` with 0 byte mismatches against `dsp_boot_sec5` and 0 unexpected writes outside the stack frame.
- **`dsp_exit` (`0x118165c0`):**
  - On the `.cinit`-initialized L2 image (`c6xabi_cleanup_ptr = 0`, `c6xabi_dtors_ptr = 0`, `c6xabi_lock_fn = c6xabi_unlock_fn = 0x11817340`), `dsp_exit(0)` executes the default lock/unlock stubs, skips both null pointers, passes through `c6xabi_abort` (`0x118173e0`), and enters `c6xabi_halt` (`0x118173e4`) in 81 cycles.
  - Seeding `c6xabi_lock_fn` (`0x11833430`), `c6xabi_dtors_ptr` (`0x11833420`), `c6xabi_cleanup_ptr` (`0x1183341c`), and `c6xabi_unlock_fn` (`0x11833434`) with synthetic caller-saved C674x stubs and calling `dsp_exit(0x13572468)` observes exact indirect call order (`lock` → `dtors(0x13572468)` → `cleanup()` → `unlock`), confirms `A4` status propagation to `dtors`, passes through `c6xabi_abort`, and enters `c6xabi_halt` in 136 cycles.

Run offline unit tests via `mise run check` ([`tests/dsp/c674x-routines.test.ts`](../tests/dsp/c674x-routines.test.ts)) and stock verification via `node tools/check-dsp-routines.ts /path/to/AH065_V0205.bin` (also run in CI `Sim Acceptance DSP sys-emu`). This verifies C99 CPU execution on stock L2 memory, not physical radio hardware (`bench`).

### Executing the audio initializer clear prefix

The `io` shard runs DSP `02-05` [stock](../data/stock-2022-12.toml)
`dsp_audio_pipeline_init` (`0x11804800`) directly under two prepared seeds
(`cpu`). It executes the real `c6xabi_push_rts` through its A3 link, checks
seven ordered stack stores, the saved B3 and the 56-byte frame, then runs the
linked `dsp_memset` with A4 = `0x11825c78`, B4 = 0 and A6 = 40. This range
ends immediately before the TX DMA buffer at `0x11825ca0`. The probe checks
A4 and B3 at caller resumption, executes two caller cycles starting at the
link, and stops before issuing the next cycle. It rejects unexpected loads
and stores outside the checked stack-save and clear footprints.

Each stock trial observes four ascending doubleword stores followed by
eight ascending byte stores, all retired at caller resumption. The
[TypeScript checker](../tools/dsp/audio-pipeline-init.ts) checks the full
696-byte report, including pre-clear, resume and final snapshots and
neighboring RAM and stack guards. The ordered stock counts are two
initializations, 24 clear stores and zero post-call stores. The
[synthetic tests](../tests/dsp/audio-pipeline-init.test.ts) separately
exercise a delayed-retirement report with two pending byte stores per trial;
it cannot satisfy the stock count check.

Exact compiler coverage includes the two-word FFT call packet and a
100-byte decode-only suffix used by the loop proof. The FFT target is
replaced with a non-returning loop only to close the disposable compile
graph, then restored. Neither the FFT call nor the decode-only suffix
executes in this probe. It does not check the later buffer loops or staging
pointers, DMA, boot completion, or physical timing and behavior.

## Interrupts and peripheral MMRs (`vectors.tsv`, `registers.tsv`)

All five active ISTP interrupt slots (`INT4`–`INT8`) are mapped to their C64x+ INTC events and hardware peripherals via `dsp_intc_map_event` (`0x11815cc8`), `dsp_intc_event_clear` (`0x11815d20`), and `dsp_intc_enable_int` (`0x11815d38`):

| ISTP slot | ISR address | INTC event | Peripheral | Role (`stock-binary`) |
| --- | --- | --- | --- | --- |
| `INT4` | `dsp_isr_int4` (`0x11812ae0`) | `0x19` (`T64P2_ALL`) | Timer64P2 (`0x01f0c000`) | Periodic tick: startup ready countdown (`dsp_boot_ready_countdown` `0x11835e54`), GPIO6/7 bit 24 heartbeat toggle, and EDMA3CC (`0x01c02268`/`0x01c02270`) watchdog recovery. |
| `INT5` | `dsp_isr_int5` (`0x11803b98`) | `0x08` (`EDMA3_0_CC0_INT1`) | EDMA3CC (`0x01c00000`) | [Reads PaRAM1 SRC and PaRAM0 DST to select audio blocks](#executing-audio-dma-setup-and-the-int5-prefix). |
| `INT6` | `dsp_isr_int6` (`0x1180f454`) | `0x26` (`UART0_INT`) | UART0 (`0x01c42000`) | MAIN ↔ DSP serial link ISR: pushes received `RBR` bytes into `dsp_uart0_rx_buf` (`0x11833248`) and drains `dsp_uart0_tx_buf` (`0x11833222`) via `dsp_uart0_tx_drain` (`0x1180f100`). |
| `INT7` | `dsp_isr_int7` (`0x11812e20`) | `0x2b` (`SPI1_INT`) | SPI1 (`0x01f0e000`) | SPI1 receive-full handler: [sample ring, averaging and S-meter readiness](#executing-spi1-and-int7). |
| `INT8` | `dsp_isr_int8` (`0x1180f6c0`) | `0x3d` (`MCASP0_INT`) | McASP0 (`0x01d00000`) | [McASP0 status capture and no-data count](#executing-mcasp0-reset-and-int8). |

The [Yaesu parts list and schematics](sources.md) identify Q6007 as a TMS320C6746.
The firmware's SPI1 base at `0x01f0e000` matches the [C6746 datasheet](https://www.ti.com/lit/ds/symlink/tms320c6746.pdf#page=21),
not the C6747 map (SPI1 at `0x01e12000`). The C6746 has no shared SRAM at
`0x80000000`. New Ghidra imports omit that block. The
[register map](../data/map/DSP-02-05/registers.tsv) includes both direct
references and registers reached via computed addresses. Register names
come from the manuals; the accesses below are separate execution evidence.

### Executing the ISTP vectors

**Each slot transfers through B0 but leaves the incoming B0 and stack
pointer intact.** The [stock probe](#executing-the-command-table-initializer)
starts separately at `0x11802000 + 32 × slot` with a drained pipeline.
It checks the first transfer from every [slot](../data/map/DSP-02-05/vectors.tsv)
with two register seeds, different B0 values per slot and stack pointers
`0x11835d20` and `0x11835c20` (`cpu`).

| Slot | First destination, not executed |
| --- | --- |
| RESET | `0x11800020` in [unloaded low L2](ghidra-decomp.md#dsp-02-05-boot-table-and-c674x-setup), not the boot-table entry |
| NMI | Its own entry `0x11802020`, after one complete pass |
| 2–3 and 9–14 | `0x11802020`, stopping before the NMI slot runs |
| INT4–INT8 | The five distinct ISR addresses above, in slot order |
| INT15 | `0x11816f00`, the boot-table entry |

The only data accesses are a word store of the incoming B0 at entry SP
minus four and a load of that word. At branch issue, B0 holds the target
and SP is down four. At the start of the fifth delay cycle, SP is back
but B0 still holds the target. At transfer, all 64 general registers match
entry and the saved word remains between untouched guards. The
[TypeScript checker](../tools/dsp/istp-vectors.ts) checks these stack accesses,
B0, SP and the resulting PC. The probe also checks the other general
registers and unchanged IRP, NRP, ISTP, CSR, TSR, IER and IFR.

The packet compiler cannot resolve the B0 jump. In the disposable import
only, a B3 branch on the same unit schedules the delay window. The probe
restores the original word before execution. It executes the original
SLEIGH target capture at issue and its indirect transfer **instead of** the
scheduler's return after five delay cycles. It never follows that PC.
These are direct slot entries, not hardware interrupt delivery, a reset
sequence or a run from vector through handler.

### Executing Timer2 startup and INT4

**The DSP link can open without a version request.** The [probe](#executing-the-command-table-initializer)
runs the stock command-table and ring initializers, Timer2 setup
(`0x11812d68`), the timer interrupt handler (`0x11812ae0`) and the
[parser](#executing-the-uart0-command-parser) against the same RAM.
It supplies one byte at the RX ring after setup and after each of the
first ten handler entries. Both trials use the probe's `0xd2` poll to
read the initialized value of [slot `0x52`](#what-reads-slot-0x52).

| Task call | No version request | Version request after tick 3 |
| --- | --- | --- |
| After setup and ticks 1–2 | No reply | No reply |
| After tick 3 | No reply | `0xf0` opens the link and returns `05 02` |
| After ticks 4–9 | No reply | `32 00` each time |
| After tick 10 | `32 00` | `32 00` |

Setup programs Timer64P2, maps event `0x19` to INT4, enables CPU IER
bit 4 and writes 10 to `dsp_boot_ready_countdown`. Every tick first writes
bit 25 to EVTCLR0 and services the timer status register. The countdown
continues even after an early version response. Tick 10 stores 1 in
`dsp_link_ready` **before** the parser runs, even when it was already 1.
No countdown tick reads the DMA progress counters.

**Tick 11 starts the heartbeat and watchdog.** The handler alternates
GPIO6/7 bit 24 set and clear writes, starting with set. It compares the
channel 1 (TX) progress value to the saved value, then checks channel 0 (RX). A
changed count needs no action beyond saving it. An unchanged count causes
an EDMA pending-register read, a clear write only if the corresponding
bit is pending, then [secondary-event and missed-event clears](#executing-mcasp0-stream-startup)
regardless of that bit. TX uses bit 1, RX bit 0. The probe crosses all four progress
patterns with all four pending masks over 16 more ticks per trial.

**Boundary:** Both trials run with two register seeds. The check compares
ordered peripheral reads and writes, non-stack stores, timer state, readiness
before and after each parser call and the UART replies. The timer and EDMA
registers are ordinary memory with supplied inputs: a write proves neither
hardware acknowledgement nor successful DMA recovery. Like the [INT6
check](#executing-the-uart0-interrupt-handler), this uses substitute return
branches for scheduling, not real interrupt delivery. Tick counts do not
establish elapsed time or the order of events on a radio.

The `core` shard requires the [cataloged](../data/dsp-reports.toml) `timers`
report (11,560 bytes, 108 records). The runner reads it once with a size bound
and requires the [restricted TypeScript checker](../tools/dsp/timer.ts) to pass.
The [offline timer tests](../tests/dsp/timer.test.ts) retain the historical
synthetic records from the retired Python model and its damage controls.

### Executing ePWM1 time-base setup

**Startup writes a period of 255 before loading compares 0 and 200.**
The [probe](#executing-the-command-table-initializer) starts inside
`dsp_epwm1_init` at `0x11814ea0`, after the PSC call. It stops on return
to `0x11814f36`, where the separate [compare window](#executing-the-epwm1-compare-path)
begins. The old clock and period helper names were reversed. The clock
helper only touches `TBCTL`; the period helper also writes `TBPRD`.

First the caller reads and rewrites two **words**, changing the low
nibble of `PINMUX5` (`0x01c14134`) to 2, then setting `CFGCHIP1`
(`0x01c14180`) bit 12. All ePWM1 accesses below are **halfwords**.
Each `TBCTL` field update reads `0x01f02000` afresh and writes it back,
even when unchanged. From an initial zero the seven writes are:

| Startup call | Inputs and effect | `TBCTL` writes |
| --- | --- | --- |
| `epwm_tb_clk_freq_cfg` (`0x118136e8`) | `184,320,000 / 18,432,000 = 10`. Set `CLKDIV` (12:10) to 0, then `HSPCLKDIV` (9:7) to 5. | `0x0000`, `0x0280` |
| `epwm_tb_pwm_freq_cfg` (`0x118137d4`) | Set `PRDLD` (3) to 1 and `CTRMODE` (1:0) to 0. Then store `floor(18,432,000 / 72,282) = 255` directly to `TBPRD` (`+0x0a`). | `0x0288`, `0x0288` |
| `epwm_tb_sync_disable` (`0x118136e0`) | Clear `PHSEN` (2). | `0x0288` |
| `epwm_tb_sync_out_mode_set` (`0x118137c0`) | Clear `SYNCOSEL` (5:4), then OR in `0x30`. | `0x02b8` |
| `epwm_tb_emulation_mode_set` (`0x118137a8`) | Clear `FREE_SOFT` (15:14). | `0x02b8` |

[TI SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf),
Tables 15-52 and 15-56, describes a divide-by-1 and divide-by-10
combination, immediate period load, up-counting, phase loading off and
sync output disabled. These are **configured fields**, not measurements
of the source clock, count rate, pin state or output frequency.

**Isolated calls.** For tested integer ratios through 14 the clock
helper sets `CLKDIV = 0` and `HSPCLKDIV = ratio >> 1`. Above 14 it
uses `HSPCLKDIV = 7` and the low three bits of the index of the highest
set bit in `floor(ratio / 14)` for `CLKDIV`. The field wraps from 7 to
0 between ratios 3583 and 3584. The period helper takes the low bit of
A8 and low two bits of B6 for the control fields. Only **B6 exactly 2**
halves the low halfword of the quotient: `0x10002` selects the same
counter mode without halving. The sync-out helper ORs in the low
halfword of B4 without restricting it to bits 5:4; B4 = 3 can set
both counter mode bits. The emulation helper uses only B4 bits 15:14.

The [TypeScript checker](../tools/dsp/epwm-timebase.ts) checks **984** isolated
calls and **8** caller windows across two scratch seeds and four control
patterns. The [stock catalog](../data/dsp-reports.toml) requires the
62,128-byte `epwm-timebase` report in the TX shard at its existing positional
output (`args[32]`). The checker compares arguments, links, ordered accesses,
final words and halfwords from `-2` through `+0x0e` (including `CMPCTL`). The clock
and period schedules run the stock unsigned divider (`0x11816940`)
and check operands and quotients against integer division for the tested
nonzero divisors only. Nested `CALLP` is unsupported, so the caller
runs each stock helper separately on the same state with two idle
advances for pending stores. The probe checks the actual return PC and
stack, then restores the link for a substitute return. This is not an
uninterrupted boot trace. Registers are plain memory; no hardware clock,
counter, synchronization or pin behavior is simulated.

### Executing the ePWM1 compare path

**The duty wrapper writes compare B, not A.** The old helper names were
reversed. With ePWM1 at `0x01f02000`, the [packet probe](#executing-the-command-table-initializer)
observes these halfword accesses. Register and field names come from
[TI SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf), pp. 515–518,
Tables 15-58 through 15-60. The table gives bit positions in `CMPCTL` at
`+0x0e`. TI defines mode 0 as shadow and mode 1 as immediate.

| Helper | Compare store | Full flag | Mode bit | Load bits |
| --- | --- | ---: | ---: | ---: |
| `epwm_load_cmpa` (`0x11813874`) | `CMPA` at `+0x12` | `SHDWAFULL` 8 | 4 | 1:0 |
| `epwm_load_cmpb` (`0x11813824`) | `CMPB` at `+0x14` | `SHDWBFULL` 9 | 6 | 3:2 |

With A8 zero the helper first reads `CMPCTL`. Its own full flag stops
the call with return value 0 and **no stores**. The opposite flag does
not block it. A8 values 1, 2 and `0x10000` skip this read, not the next two.
On success the helper reads and rewrites `CMPCTL` twice: first setting the mode field
from the low bit of A6, then the load field from the low two bits of B6.
It writes the low halfword of B4 to its compare register and returns 1.
Even unchanged fields get the read/write pair.

- **Startup:** The window in `dsp_epwm1_init` (`0x11814e84`) starts at
  `0x11814f36` and stops before `0x11814f68`, after both helpers return.
  It forces A to 0 with mode 1 and load 3, then B to 200 with mode 1 and
  load `0x0c`. The latter supplies **zero** after masking. Starting from
  zero, `CMPCTL` ends at `0x53`. Separate windows check the
  [time base](#executing-epwm1-time-base-setup) and
  [action selection](#executing-epwm1-output-setup).
- **Duty:** `dsp_epwm1_set_duty` (`0x11814e60`) forces B with the same
  mode and load as startup. It does not limit its input to a byte:
  `0xffff` stores `0xffff` and `0x10000` stores zero. A is untouched.
- **AGC:** Enter `dsp_agc_pwm_output` (`0x118077a0`) at `0x11807844`
  with a supplied integer conversion result in A4 and a saved return link.
  The tail caps the **unsigned** word at `0xffff`. It stores bits 15:8
  at `0x11835d90` and bits 13:6 at `0x11835d8e`. It then mirrors bits
  13:6 at `dsp_agc_state + 0x2c` and bits 15:8 at `+0x30`, all as halfwords.
  For `0x9abc`, the wrapper receives `0x9a`, not `0x6a`. The separate
  [S-meter check](#executing-the-two-meter-polls) uses the low byte at
  `+0x2c` (`0x11832fd4`) as its reply's high byte. These checks do not
  run the producer and meter together.

The [TypeScript checker](../tools/dsp/epwm-compare.ts) checks ordered
accesses, return values and neighboring halfwords under two register
seeds and four initial controls (neither, either or both flags): **1,536**
direct helper calls, **56** wrapper calls, **8** startup windows and **128**
AGC tails. The [stock catalog](../data/dsp-reports.toml) requires the
94,664-byte `epwm` report in the TX shard at its existing positional output
(`args[30]`). The startup stop uses an unissued temporary loop. At the AGC
call the probe runs the stock wrapper and B helper as a separate schedule
on the same state and resumes through a substitute return. It checks the
links and stack. The control register is ordinary memory: flags are supplied,
not generated by hardware. This does not execute the AGC calculation or
conversion, model shadow transfers, or establish a waveform, analog response
or audio behavior.

### Executing ePWM1 output setup

**Both compares select actions on A.** The next window in `dsp_epwm1_init`
starts at `0x11814f68` with the compare B success result and link supplied.
The [probe](../tests/ghidra/C674xProbe.java) runs the six calls together
and stops on the last return to `0x11814fd8`, before the epilogue. These
are CPU halfword accesses relative to `0x01f02000`:

| Helper | Startup accesses, in order |
| --- | --- |
| `epwm_aq_action_on_a_cfg` (`0x118138f0`) | Write `0x0120` directly to `AQCTLA` (`+0x16`), then read `AQSFRC` (`+0x1a`) and write it back with bits 1:0 clear. No access to `AQCTLB` (`+0x18`). |
| `epwm_db_output_mode_set` (`0x118138cc`) | Read `DBCTL` (`+0x1e`) and clear bits 1:0. |
| `epwm_chopper_disable` (`0x11813950`) | Read `PCCTL` (`+0x3c`) and clear bit 0. |
| `epwm_tz_trip_disable` (`0x11813774`), twice | Selector 0 clears `TZSEL` (`+0x24`) bit 8. Selector 1 reads the new halfword and clears bit 0. From `0xffff` the writes are `0xfeff`, then `0xfefe`. |
| `epwm_db_noop` (`0x118138c8`) | Returns without a data access. |

**Register interpretation (`manual`).** [TI SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf)
(Tables 15-62 through 15-64, 15-67, 15-70 and 15-72) decodes `0x0120`
as **set A** on an up-count compare A match (`CAU = 2`) and **clear A**
on an up-count compare B match (`CBU = 1`). Zero, period and down-count
matches select no action. The [duty wrapper](#executing-the-epwm1-compare-path)
changes the compare value for the clear event, not the output channel.
The other writes select no A software-force action, bypass dead-band and
chopping, and deselect `OSHT1` and `CBC1`. `AQSFRC` bit 2 (the one-shot
trigger) retains its supplied value in the write.

The [TypeScript checker](../tools/dsp/epwm-output.ts) checks **8** windows under
two scratch-register seeds and four initial control patterns. The
[stock catalog](../data/dsp-reports.toml) requires the 23,512-byte `epwm-output`
report in the TX shard at its existing positional output (`args[31]`). The
checker compares helper targets, links, arguments, ordered accesses and the
guarded image from `+0x14` through `+0x3f`. **352** isolated calls use two idle advances
after return to retire stores. Only the low two bits of B4, A6, B6, A8,
B8 and A10 populate `ZRO`, `PRD`, `CAU`, `CAD`, `CBU` and `CBD`; B10
supplies the two force-action bits. Dead-band also masks B4 to two bits,
but trip selectors 2, `0x10000`, `0x10001` and `0xffffffff` produce no
access. Peripheral registers are plain memory. This window does not
generate counter or trip events, resolve simultaneous matches, or
establish a waveform or physical output.

The offline [compare](../tests/dsp/epwm-compare.test.ts),
[output](../tests/dsp/epwm-output.test.ts) and
[time-base](../tests/dsp/epwm-timebase.test.ts) tests pin the synthetic report
bytes and record boundaries. They reproduce all 37 rejection inputs from the
retired Python tests: ten for compare, twelve for output and fifteen for time base.

### Executing audio DMA setup and the INT5 prefix

**The old buffer names had RX and TX reversed.** Here the direction is
relative to McASP0, not the radio's operating mode. The [C6746 datasheet](https://www.ti.com/lit/ds/symlink/tms320c6746.pdf)
(p. 20 and Table 6-12) identifies the data port at `0x01d02000` and EDMA
synchronization events 0 (receive) and 1 (transmit). The
[probe](../tests/ghidra/C674xProbe.java) runs `dsp_edma3_audio_setup`
(`0x1180f868`) through both channel requests and six PaRAM copies.

| Direction | Template | Initial set → linked sets | RAM addresses in set order |
| --- | --- | --- | --- |
| Port → RAM (RX) | `0x1181ea98` | 0 → 40 → 41 → 40 | `0x118260a0`, `0x118260a0`, `0x118262a0` |
| RAM → port (TX) | `0x1181eab8` | 1 → 42 → 43 → 42 | `0x11825ca0`, `0x11825ca0`, `0x11825da0` |

Each set describes **64 four-byte transfers**, not 512 bytes even where
receive addresses are 512 bytes apart. The port stays fixed and the RAM
address advances by four. The first linked set repeats the initial RAM
address on each side. Only sets 40 and 41 request a completion interrupt,
both with completion code 0. The channel request temporarily selects code
1 for channel 1, but the copy overwrites it. See [SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf)
§16.2.3.2 and pp. 603–604 for the fields. These are descriptor writes,
not observed hardware transfers or evidence of a sample rate.

**Which block does INT5 select?** The entry at `0x11803b98` sets GPIO0/1
bit 16 and reads region 1 IPR. With bit 0 clear it skips the block selection.
Otherwise it writes 1 to ICR, reads PaRAM1 SRC and later PaRAM0 DST, and
**writes RAM pointers, not the descriptors**. For each unsigned address
below the higher block base it selects that higher block, otherwise the
lower one. TX goes to `0x11835d54`, RX to `0x11835d58`. Supplying pending
bit 0 immediately after setup selects both high blocks without requiring
any DMA activity.

That same bit-0 path advances the **channel 1 watchdog** value at
`0x11835d7c`. When the 32-bit increment exceeds 100, INT5 writes zero,
flips bit 2 of the shared heartbeat word and sets or clears GPIO6/7 bit
26 accordingly. Timer2 toggles a different bit in that word. A watchdog
value is not a monotonic tally of completions for the corresponding channel.

**Execution boundary:** The [restricted TypeScript checker](../tools/dsp/dma.ts)
checks ordered register traffic and non-stack stores. Each seed covers the
setup result, two bit-0-clear masks and 360 combinations of pending bits, both address
thresholds and counter boundaries. Registers are ordinary memory, including
write-only registers. The scheduler cannot return while the pipelined copy
is draining, so the probe moves its return five idle cycles later in the
disposable import. It stops INT5 before `dsp_tx_rx_switch_check`, allowing
two idle cycles for the last store. No audio processing, vector dispatch,
interrupt return or cycle timing is inferred. The `io` shard requires all
728 records of the 64,310-byte `dma` report: one setup and 363 INT5 prefixes
per seed.

### Executing McASP0 stream startup

The [probe](../tests/ghidra/C674xProbe.java) runs `dsp_mcasp0_edma_start`
(`0x1180f9c0`) through the [DMA setup](#executing-audio-dma-setup-and-the-int5-prefix)
and the final register restore. It routes EDMA event 8 to INT5 and McASP0
event 61 to INT8. IER goes from `0x50` to `0x170`. Both FIFO controls go
from `0x101` to `0x10101`. Serializer 0 receives and serializer 1 transmits.

**What is on the serial link?** The register writes request two 32-bit
slots per frame, MSB first, with no one-bit delay. Both masks select 24
bits. Receive format `0xd7f2` rotates right by eight and pads from bit 23;
transmit format `0x80f6` rotates right by 24 and pads with zeros. Both
frame controls are `0x111`. ACLKXCTL ends at `0x80`: synchronous operation
with an external bit clock. The transmit side supplies the frame and bit
clock to both sections, with an external falling-edge frame start. See
[SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf), pp. 1071–1074 and 1084–1087.

That gives **64 serial clocks per frame**, consistent with the
[CS4270 request](#executing-the-cs4270-startup-writes). At one EDMA word
per slot, each 64-word descriptor covers 32 frames. Neither agreement
establishes clock frequency, lock or measured audio throughput.

**The watchdog does not enable transfers.** The [C6746 register tables](https://www.ti.com/lit/ds/symlink/tms320c6746.pdf)
(pp. 98–100, 135–138) distinguish three region 1 registers. Startup uses
all three. The INT4 watchdog uses only the first of these:

| EDMA3CC offset | Role in the executed paths |
| --- | --- |
| `+0x2240` SECR | Write the channel bit to clear a secondary event, then update EMCR at `+0x308`. Startup checks channels 0 then 1; INT4 checks 1 then 0. |
| `+0x2230` EESR | Enable channel events after those clears. Not the completion interrupt register. |
| `+0x2260` IESR | Enable completion interrupts during the earlier channel requests. |

**Where can startup wait?** The DSP polls the global control bits as it
releases the high-frequency clock dividers, serializers, state machines
and frame syncs. The probe returns the values just written. Separately,
startup waits for XSTAT bit 5 to **clear** twice: before the SECR/EESR
sequence and after serializer release. The [TypeScript checker](../tools/dsp/stream.ts)
compares 343 accesses with immediate clear and 348 with repeated set bits
under each of two register seeds. The [stock report catalog](../data/dsp-reports.toml)
requires all four records (11,056 bytes) as `startup` in the `io` shard at
its existing positional output. The [offline tests](../tests/dsp/stream.test.ts)
pin the record boundaries and order and cover all 14 rejection cases from
the former Python checker, including a missing XSTAT poll. All other
peripheral reads use ordinary memory, including reads of clear registers.
No hardware response is implied.

**Scheduling limits:** The compiler cannot nest the descriptor calls or
schedule `MPY32`. At the nested call the probe runs the DMA schedule with
the caller's stack and return address. For each FIFO multiply it executes
the original instruction's SLEIGH operations separately at issue, checking
both operands and the product are 1. It makes no latency claim. The probe
switches to the stock restore after the final call's five idle cycles as
in the UART task. Temporary changes exist only in the disposable import.

### Executing McASP0 reset and INT8

The [DSP probe](../tests/ghidra/C674xProbe.java) runs the GPIO setup before
`dsp_mcasp0_psc_init` (`0x1180f810`), so the pin-mux helper sees the
previous routine's writes. With idle PSCs and enabled module status supplied,
the DSP requests state 3 for PSC1 module 7 and PSC0 modules 0 and 1, updates
PINMUX0 and PINMUX2, then writes zero to the receive and transmit global
control aliases (RGBLCTL, XGBLCTL), in that order. This checks the requests,
not clock transitions, DMA startup or a running audio interface.

**What does the counter measure?** On each INT8 entry (`0x1180f6c0`) the
handler reads McASP0 RSTAT, saves it at `0x11835db4`, reads XSTAT and reloads
the saved RSTAT before storing XSTAT at `0x11835db8`. Bit 5 in each word
is a data-ready flag ([SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf), pp. 1078 and 1091).
The counter at `0x11835db0` does **not** count individual error flags:

| RDATA | XDATA | Counter access |
| --- | --- | --- |
| Clear | Clear | Read and increment, wrapping at 32 bits |
| Clear | Set | Read and write the same value |
| Set | Either | No read or write |

The final non-stack store clears INTC event `0x3d` (EVTCLR1 bit 29). The
handler never writes the status registers. The [TypeScript checker](../tools/dsp/mcasp.ts)
compares the accesses as well as all three saved words. The stock catalog
requires the 35,618-byte `mcasp` report in the `io` shard at its existing
positional output: one reset record and 256 handler records per seed.
The [offline tests](../tests/dsp/mcasp.test.ts) pin the record boundaries
and order and cover all eight rejection cases from the former Python
checker, including a record swap. For each flag pair the probe sets no
other bits, all other bits and each other bit individually on either side:
**256 status pairs per seed**. Some combinations include
reserved bits. These are supplied words at handler entry, not evidence that
hardware generates those interrupts. The probe uses the same bounded return
as INT6, not vector dispatch or real interrupt re-enable.

### Executing the CS4270 startup writes

The [DSP Unit drawings](sources.md) for both 2017 lot ranges (`DSP 02-05`
hardware) show Q6005, a Cirrus Logic CS4270. Late-production `EDSP-UNIT`
rev 5 boards (`DSP 02-06`–`02-08+`) replace Q6005 with a TI `TLV320AIC3204`
— see [EDSP-UNIT rev 5 hardware revision](#edsp-unit-rev-5-hardware-revision-tlv320aic3204-and-mx29gl640ebxei-70g)
below. On `CS4270` boards, the codec control port is driven by GPIO, not the
SPI1 ADC interface. Matching the C6746 pin functions to the drawings gives:

| GPIO | DSP ball | Codec signal |
| --- | --- | --- |
| GP0[13] | C2 | Active-low reset |
| GP0[7] | A4 | Active-low control select |
| GP0[6] | B4 | Control data in |
| GP0[5] | B3 | Control clock |

The [probe](../tests/ghidra/C674xProbe.java) executes the stock GPIO setup
(`0x11816860`) and codec routine (`0x11812a0c`) as separate calls. All four
pins are outputs. The codec routine drives reset high, then selects the
chip seven times. It skips the leading word at `0x1181eb04`. Each select
interval reads one successive word starting at `0x1181eb08` and drives
bits 23 through 0, data first, then clock high and low. Two stock-table
trials with different seeds and one synthetic table give **519 GPIO
writes per call**. The control changes the unused high byte as well as the
payload. Only the low 24 bits reach the pins.

Sampling data on each clock rise gives the CS4270 write address and
registers 2 through 8 in order. The [datasheet](https://statics.cirrus.com/pubs/proDatasheet/CS4270_DS686F2.pdf)
(§§6.2 and 8, Table 7) gives the following interpretation:

- Power control clears freeze and power-down. Mode control selects
  double-speed master with the divide-by-1.5 setting: 192 master clocks
  and 64 serial audio clocks per stereo frame. These are ratios, not a
  measurement of the board's sample rate.
- ADC and DAC use left-justified data. The two DAC volume controls are
  independent, both at 0 dB. Auto-mute and the ADC/DAC mutes are off.

The [TypeScript checker](../tools/dsp/codec.ts) compares every table read,
GPIO write and delay-counter access. The [stock report catalog](../data/dsp-reports.toml)
requires the 962,520-byte `codec` report in the `io` shard at the existing
positional output. The [offline tests](../tests/dsp/codec.test.ts) pin the
bytes, order and boundaries of the three 320,840-byte synthetic records
and preserve all nine rejection cases from the former Python checker.

There are 190 calls to `dsp_codec_spi_delay` plus inlined loops. One delay
unit advances `0x11835ed8` by 46. There are ten units after reset, then per
frame one after select, two per bit, one before deselect and ten after it. That makes **19,780 increments**, not
19,780 CPU cycles. The GPIO routine gets two idle advances to retire its
last store. The codec routine runs through the stock delay helper and
returns via its saved link. Neither a codec nor a clock source is emulated.
In particular the datasheet recommends power-down during ratio changes;
these writes alone cannot establish the codec's response or clock lock.

### EDSP-UNIT rev 5 hardware revision (TLV320AIC3204 and MX29GL640EBXEI-70G)

Macro inspection of a late-production 2026 (Lot 20) DSP daughterboard
marked **`EDSP-UNIT`**, **`FET-ML 94V-0 26601`**, boxed **`5`** (shipping
with factory `MAIN 01-10` / `DSP 02-08` / `LCD 01-01`; see
[DSP Unit hardware revisions](hardware.md#dsp-unit-hardware-revisions) and
[#688](https://github.com/rwjblue/ft-891-firmware-study/issues/688))
confirms why flashing stock `DSP 02-05` (`AH065_V0205.dat`) locks up these
radios while MAIN-only builds run normally alongside untouched factory
`DSP 02-08`.

#### Why `DSP 02-05` stalls on `EDSP-UNIT` rev 5

1. `dsp_codec_spi_init` (`0x11812a0c`) clocks out seven **24-bit**
   `CS4270` register writes over GPIO (`GP0[5..7,13]`) expecting `CS4270`
   rising-edge sampling and double-speed master ratios (`192 MCLK` and
   `64 BCLK` per stereo frame: `96 kHz` `WCLK`, `6.144 MHz` `BCLK`,
   24-bit left-justified in 32-bit slots).
2. `EDSP-UNIT` rev 5 replaces the `CS4270` with a **TI `TLV320AIC3204`**
   (32-pin VQFN `RHB`), which uses a paged register map (16-bit SPI Mode 1
   frames or I²C) and powers up with `BCLK`/`WCLK` configured as inputs
   (`P0_R27 D3:D2 = 00`).
3. `dsp_main` calls [`dsp_mcasp0_edma_start`](#executing-mcasp0-stream-startup)
   (`0x1180f9c0`) in McASP0 slave mode **before** enabling global
   interrupts (`CSR.GIE`) or entering `dsp_uart0_cmd_task` (`0x1180eb20`).
   With `BCLK` and `WCLK` absent, McASP0 stream startup stalls waiting on
   serial clocks and the DSP never answers MAIN's UART0 handshake.

#### `TLV320AIC3204` zero-PLL clocking (`manual`)

With the unchanged **`18.432 MHz`** master crystal routed to `MCLK`
(`CODEC_CLKIN = MCLK`, `P0_R4 = 0x00`, PLL disabled), matching the
`CS4270` / McASP0 bus ratios (`96 kHz` `WCLK`, `6.144 MHz` `BCLK`,
24-bit left-justified, 64 BCLK/frame) requires
`MCLK / fS = 18.432 MHz / 96 kHz = 192 = 3 × 64`. Checking every constraint
in [TI SLOS602E](https://www.ti.com/lit/ds/symlink/tlv320aic3204.pdf) and
[TI SLAA557](https://www.ti.com/lit/ml/slaa557/slaa557.pdf) (§2.3.3.3 p. 37,
Table 2-7 p. 22, Table 2-16 p. 39, §2.4.6 p. 51, §2.6.2 p. 69, §2.7 &
Table 2-25 pp. 74–76, pp. 98–102):

| Path / Clock | Formula & `SLAA557` Constraint | Verified Zero-PLL Setting | Resulting Rate / Margin |
| --- | --- | --- | --- |
| `CODEC_CLKIN` | `≤ 50 MHz` (`DVDD ≥ 1.26 V`); `≤ 110 MHz` (`DVDD ≥ 1.65 V`, odd dividers) | `P0_R4 = 0x00` (`MCLK`) | `18.432 MHz` |
| DAC dividers | `NDAC × MDAC × DOSR = 192`; `2.8 MHz < DOSR × fS < 6.2 MHz` (`≤ 6.758 MHz` abs max); `MDAC × DOSR / 32 = 6 / NDAC ≥ RC` | `NDAC = 1` (`P0_R11 = 0x81`), `MDAC = 3` (`P0_R12 = 0x83`), `DOSR = 64` (`P0_R13 = 0x00`, `P0_R14 = 0x40`) | `DAC_CLK = 18.432 MHz` (`≤ 25 MHz`), `DAC_MOD_CLK = 6.144 MHz`, `DAC_FS = 96 kHz`, RC budget **`6`** |
| DAC block | Stereo `RC ≤ 6`; Filter B requires `DOSR` multiple of 4 | **`PRB_P7`** (`P0_R60 = 0x07`, Filter B, `RC = 6`) | Passband `0–0.45 fS` (`43.2 kHz`, `±0.015 dB`), stopband `-58 dB` (Table 2-20 p. 45). **Reset default `PRB_P1` (`RC = 8`) violates zero-PLL RC limit.** |
| ADC dividers | `NADC × MADC × AOSR = 192`; `P0_R20` allows `AOSR ∈ {32, 64, 128, 256}`; `MADC × AOSR / 32 ≥ RC` | `NADC = 1` (`P0_R18 = 0x81`), `MADC = 3` (`P0_R19 = 0x83`), `AOSR = 64` (`P0_R20 = 0x40`) | `ADC_CLK = 18.432 MHz`, `ADC_MOD_CLK = 6.144 MHz` (`≤ 6.758 MHz`), `ADC_FS = 96 kHz`, RC budget **`6`** (`NADC = 3, MADC = 1` gives `2 < 3`, invalid for stereo) |
| ADC block | `AOSR = 64` allows `PRB_R1`–`R12` (Filter A/B); **`AOSR = 32` / Filter C is unusable** (`0.11 fS = 10.56 kHz` passband, `-60 dB` at `0.28 fS = 26.88 kHz` cuts the 24 kHz 3rd IF at `0.25 fS`, Table 2-13 p. 30) | **`PRB_R7`** (`P0_R61 = 0x07`, Filter B, `RC = 3`) or **`PRB_R1`** (`0x01`, Filter A, `RC = 6`) | Both pass `0–0.39 fS` (`37.44 kHz`, covering 24 kHz 3rd IF): Filter B `-46 dB` stopband / `11/fS` delay; Filter A `-73 dB` / `17/fS` (Tables 2-11 & 2-12 pp. 28–29) |
| Audio bus & `BCLK N` | LJF 24-bit master; `BCLK/frame (64) > 2 × word_length (48)` (§2.6.2 p. 69); `BDIV_CLKIN ≤ 25 MHz` (`DVDD ≥ 1.26 V`) | `P0_R27 = 0xEC` (LJF, 24-bit, `BCLK`/`WCLK` out), `P0_R28 = 0x00` (offset 0), `P0_R29 = 0x00` *(or `0x04` clocks-always-on, `BDIV_CLKIN = DAC_CLK`)*, `P0_R30 = 0x83` (`BCLK N = 3`) | `BCLK = 18.432 / 3 = 6.144 MHz`, `WCLK = 96 kHz`, `64 BCLK/frame`; default LJF polarity (`WCLK` high = L, low = R; data valid on rising `BCLK`) matches `CS4270` and McASP0 (`AFSXCTL = 0x111`, `ACLKXCTL = 0x80`) |

- *Alternative zero-PLL DAC splits:* `NDAC = 1, MDAC = 4, DOSR = 48` (`DAC_MOD_CLK = 4.608 MHz`) and `NDAC = 1, MDAC = 6, DOSR = 32` (`3.072 MHz`) also keep `RC` budget `6` with `BCLK N = 3` from `DAC_CLK`. Alternatively, `P0_R29 D1:D0 = 01` (`BDIV_CLKIN = DAC_MOD_CLK = 6.144 MHz` when `DOSR = 64`) works with `P0_R30 = 0x81` (`N = 1`).
- *PLL alternative (if `RC = 8` blocks were required):* Running `PRB_P1` / `PRB_P8` / `PRB_P9` (`RC = 8`) requires enabling the PLL (e.g., `P=1, R=1, J=5, D=0` → `PLL_CLK = 92.16 MHz`, `NDAC = 3, MDAC = 5, DOSR = 64` → RC budget `10 ≥ 8`, requiring `DVDD ≥ 1.65 V` because `DAC_CLK = 30.72 MHz > 25 MHz`). Whether Yaesu's `DSP 02-08` runs zero-PLL (`PRB_P7`) or enables the PLL is a Stage 2 unknown.

#### Minimal `TLV320AIC3204` control framing and paged bring-up (`manual`)

Both control transports execute the same paged `(page, reg, val)` register writes after a hardware reset (`RESET` pin 31 low `≥ 10 ns`, then `≥ 1 ms` startup lockout after release or software reset `P0_R1 = 0x01`, `SLAA557` §§3.1–3.2 p. 86):

- **3-wire / 4-wire SPI (`SPI_SELECT` pin 12 = HIGH, `SLOS602E` §7.18 p. 22 & §9.3.8.2 p. 35; `SLAA557` §2.8.2 p. 80):**
  - 16-bit write frame (MSB first): `[A6 A5 A4 A3 A2 A1 A0 R/W=0] [D7..D0]` while `SS` (pin 9) is low, clocked on `SCLK` (pin 8) with data on `MOSI` (pin 10).
  - **Timing difference vs. `CS4270`:** `TLV320AIC3204` uses **SPI Mode 1 (`CPOL = 0, CPHA = 1`)** — `SCLK` idles low, `MOSI` changes on the rising edge and is latched on the **falling** edge (`t_su ≥ 10 ns`, `t_h(DIN) ≥ 10 ns` at `IOVDD = 3.3 V` / `15 ns` at `1.8 V`; max `SCLK` 20 MHz at 3.3 V / 10 MHz at 1.8 V), whereas `CS4270` latches 24-bit frames on the **rising** edge.
- **I²C (`SPI_SELECT` pin 12 = LOW, `SLOS602E` §7.17 p. 21 & §9.3.8.1 p. 35; `SLAA557` §2.8.1 pp. 78–80):**
  - Fixed 7-bit slave address **`0x18`** (`0011000b`; 8-bit write address **`0x30`**), up to 400 kHz Fast-Mode.
  - Single write: `START → 0x30 (ACK) → reg (ACK) → data (ACK) → STOP` (auto-incrementing on consecutive data bytes before `STOP`).

Minimal register bring-up sequence (Stage 2 power-rail and analog-routing writes are explicitly marked TBD — do not assume values before hardware verification):

| Step | Page | Register | Value | Purpose / Stage 2 Gate |
| --- | ---: | --- | --- | --- |
| 1 | 0 | `0x00`, `0x01` | `0x00`, `0x01` | Select Page 0, issue software reset, wait `≥ 1 ms` (`SLAA557` §3.2 p. 86). |
| 2 | 0 | `0x04` | `0x00` | `CODEC_CLKIN = MCLK` (zero-PLL). |
| 3 | 0 | `0x0B`–`0x0E` | `0x81`, `0x83`, `0x00`, `0x40` | Power up `NDAC = 1`, `MDAC = 3`, set `DOSR = 64` (`96 kHz`). |
| 4 | 0 | `0x12`–`0x14` | `0x81`, `0x83`, `0x40` | Power up `NADC = 1`, `MADC = 3`, set `AOSR = 64` (`96 kHz`). |
| 5 | 0 | `0x3C`, `0x3D` | `0x07`, `0x07` *(or `0x01`)* | Select `PRB_P7` (`RC = 6`) and `PRB_R7` (`RC = 3`) or `PRB_R1` (`RC = 6`). |
| 6 | 0 | `0x1B`–`0x1E` | `0xEC`, `0x00`, `0x00` *(or `0x04`)*, `0x83` | 24-bit LJF codec-master (`BCLK`/`WCLK` out), 0 offset, `BDIV_CLKIN = DAC_CLK`, `BCLK N = 3` (`6.144 MHz`). |
| 7 | 1 | `0x00`, `0x01` | `0x01`, `0x08` | Select Page 1; disable weak internal `AVDD`–`DVDD` tie (`SLAA557` §2.9 p. 81). |
| 8 | 1 | `0x02` | **`TBD (Stage 2)`** | **`0x00`** if external 1.8 V `AVDD` from `TPS650061` (analog blocks on, internal `A-LDO` **OFF** — never enable `A-LDO` against an external supply), or **`0x01`/`0x21`** if using internal `A-LDO` from `LDOIN`. |
| 9 | 1 | `0x0A`, `0x7B`, `0x47` | **`TBD`**, `0x01`, `0x31` | Common-mode `P1_R10` (`0x00` = 0.9 V for `AVDD ≥ 1.8 V`, `0x40` = 0.75 V for `AVDD < 1.8 V`, **Stage 2**); 40 ms REF charge; 3.1 ms input quick charge. |
| 10 | 1 | `0x34`–`0x3C`, `0x0E`–`0x13`, `0x09` | **`TBD (Stage 2)`** | `IN1`/`IN2`/`IN3` input routing, impedance (`10`/`20`/`40 kΩ`), PGA gain, and `LOL`/`LOR` routing, gain and driver power-up. |
| 11 | 0 | `0x00`, `0x3F`, `0x40`, `0x51`, `0x52` | `0x00`, `0xD4`, `0x00`, `0xC0`, `0x00` | Select Page 0; power up & unmute stereo DAC (`L→L`, `R→R`) and stereo ADC. |

#### Macronix `MX29GL640EBXEI-70G` sector layout and DVS compatibility

The parallel NOR flash on `EDSP-UNIT` rev 5 is a **Macronix `MX29GL640EBXEI-70G`**
(64 Mbit / 8 MiB, 2.7–3.6 V, **Bottom Boot `EB`**, `48-LFBGA` `6 × 8 mm`, 70 ns,
pin- and command-compatible cross-reference to Spansion `S29GL064N90BFI04` per
[Macronix AN0220V1](https://www.mxic.com.tw/Lists/ApplicationNote/Attachments/1974/AN0220V1%20-%20Comparing%20Spansion%20S29GL_N%20with%20Macronix%20MX29GL_E.pdf),
Tables 2-1, 4-1, 6-2, 9-1 & 10-1):

- **Sector map (135 sectors total, 8 MiB = `0x000000`–`0x7FFFFF` byte / `0x000000`–`0x3FFFFF` 16-bit word):**
  - `SA0`–`SA7`: **8 × 8 KiB** (`4 K-word`) Bottom Boot sectors at byte offsets `0x000000`–`0x00FFFF` (EMIFA CS2 `0x60000000`–`0x6000FFFF`). Any flash writer erasing inside `0x000000`–`0x00FFFF` must address all eight 8 KiB sectors rather than assuming a single 64 KiB sector (`DSP WRITE MODE` remains functional on rev 5).
  - `SA8`–`SA134`: **127 × 64 KiB** (`32 K-word`) uniform main sectors at byte offsets `0x010000`–`0x7FFFFF` (EMIFA CS2 `0x60010000`–`0x607FFFFF`).
- **Exact compatibility with `DSP 02-05` DVS EMIFA CS2 driver (`tools/dsp/voice-erase.ts`, `tools/dsp/voice-recording.ts`):**
  - **Address range:** DVS channels 0–4 occupy `0x60180000`–`0x603FFFFF` (`5 × 512 KiB = 40 × 64 KiB`, sectors **`SA31`–`SA70`**), entirely inside the uniform 64 KiB region (`≥ 0x010000`) and leaving the upper 4 MiB (`0x60400000`–`0x607FFFFF`) unused. Each channel caps at 15,000 × 32 B = `480,000 B < 512 KiB`.
  - **Unlock addressing:** `DSP 02-05` writes halfwords `0xAA` to `0x60000AAA` and `0x55` to `0x60000555` (`STH` ignores bit 0 → `0x60000554`). On the C6746 16-bit EMIFA bus (`word_addr = byte_addr >> 1`), these drive exact `MX29GL640E` Word Mode unlock addresses **`555h`** and **`2AAh`**.
  - **Sector Erase (`0x80` / `0x30`):** Matches `MX29GL640E`'s 6-cycle erase sequence at `0x10000` stride, polling for `0xFFFF` (`Q7 = 0` / toggling `Q6` while erasing; `0.6 s` typ per 64 KiB sector).
  - **16-word Write-Buffer Programming (`0x25` / `0x29`):** Matches `MX29GL640E`'s exact **16-word (32-byte)** write buffer (`0x25`, count `N - 1 = 0x0F`, 16 halfwords, confirm `0x29`). Because DVS channels start at `0x80000`-aligned addresses and advance by 32 bytes per transfer, every burst stays strictly within one `Amax..A4` write-buffer page (no Write Buffer Abort), and `100 µs` typ buffer program time is well within the DVS flush cadence.
  - **Manufacturer ID (`0xC2` vs `0x01`):** `DSP 02-05` never issues the `0x90` Autoselect command, so the vendor ID difference has no effect. The flash replacement is **not** the cause of the `DSP 02-05` lockup.

#### Verified facts vs. Stage 2 hardware-blocked unknowns

| Category | Verified (Stage 1: macro photos, public datasheets & `DSP 02-05` traces) | Stage 2 Hardware-Blocked Unknowns (do not guess) |
| --- | --- | --- |
| **Board & silicon** | `EDSP-UNIT` / `FET-ML 94V-0 26601` / boxed `5`; `TMS320C6746EZWT`, `18.432 MHz` crystal, `TLV320AIC3204` (`RHB`), `MX29GL640EBXEI-70G`, `TPS650061`, `ADC101S021`, 2× `NJM12904`; four unpopulated right-edge DNP LED + resistor pads (not JTAG). | Updated Yaesu schematic / parts list, bottom-side component population, and any official `DSP 02-08` image. |
| **Audio serial bus** | `TLV320AIC3204` pins 1–5 (`MCLK`, `BCLK`, `WCLK`, `DIN`, `DOUT`) route directly via five vias toward the C6746; zero-PLL `18.432 MHz → 96 kHz WCLK / 6.144 MHz BCLK` 24-bit LJF master config verified (`PRB_P7` + `PRB_R7`/`R1`, `NDAC = NADC = 1`, `MDAC = MADC = 3`, `DOSR = AOSR = 64`, `BCLK N = 3`). | Whether factory `DSP 02-08` runs zero-PLL (`PRB_P7`) or enables the PLL (`RC ≥ 8`), and exact McASP0 slot-to-channel polarity/assignment on `V02-08`. |
| **Control bus** | Pin 8 (`SCLK/MFP3`) routes to a via; pins 9 (`SCL/SS`), 10 (`SDA/MOSI`) and 31 (`RESET`) each pass through a 0402 series resistor to a via; pin 11 (`MISO/MFP4`) has no visible top-side trace (write-only control); SPI Mode 1 (`CPOL = 0, CPHA = 1`, 16-bit) and I²C (`0x18`) framing verified. | **`SPI_SELECT` (pin 12) strap polarity** (no visible top-side trace; routing pin 8 points toward SPI, not yet continuity-proven) and exact C6746 ball connections for pins 8, 9, 10 and 31. |
| **Power & LDO rails** | Local decoupling present on `IOVDD`, `REF`, `AVDD`, `LDOIN/HPVDD` and `DVDD`; `SLAA557` requires `P1_R1 = 0x08` and forbids enabling internal `A-LDO` against an external `AVDD` rail. | **`LDO_SELECT` (pin 30) strap polarity**, whether `AVDD` and `DVDD` are fed by external 1.8 V rails from `TPS650061` or by internal LDOs, and resulting `P1_R2` / `P1_R10` (`0.9 V` vs `0.75 V` CM) values. |
| **Analog routing** | `HPL`/`HPR` appear unused; `LOL`/`LOR` route toward the `NJM12904` op-amps; `IN1`/`IN2` and adjacent passive networks carry analog inputs. | Exact mapping of `IN1_L/R`, `IN2_L/R`, `IN3_L/R` and `LOL`/`LOR` to RX 3rd-IF vs. TX audio/mic paths, single-ended vs. differential topology, input impedance, PGA gain, and DAC/line-out attenuation and phase. |
| **Parallel NOR flash** | `MX29GL640EBXEI-70G` Bottom Boot (`8×8 KiB` + `127×64 KiB`), 16-word write buffer (`0x25`/`0x29`) and sector erase (`0x80`/`0x30`) verified compatible with `DSP 02-05` DVS CS2 region (`0x60180000`–`0x603FFFFF`, `SA31`–`SA70`). | Exact DSP flash-loader layout within `0x000000`–`0x17FFFF` and whether `V02-08` makes any flash-layout changes. |

### Executing SPI1 and INT7

**When is an S-meter sample ready?** With phase bit 1 initially clear,
10,000 receive-full events outside scope mode fill and wrap the ring but
leave readiness clear. Sample **10,001** starts averaging. Sample **20,002**
stops averaging but **does not clear readiness**. An active-scope receive
clears it. These are event counts in the CPU probe, not elapsed time.

The [DSP Unit diagrams](sources.md) for both lot ranges connect SPI1 to
Q6004, an ADC101S021. Its analog input comes from the `CN_IGC` net. The
SPI1 clock, chip select 0 and data input match the PINMUX5 fields written
by `dsp_pinmux_spi1_init`. This is not the separate audio codec interface.
TI's [ADC timing diagram](https://www.ti.com/lit/ds/symlink/adc101s021.pdf) shows two trailing
zero bits after ten data bits. The handler shifts right by two; it does
**not** mask the result to ten bits. The probe also supplies nonphysical
inputs to distinguish these operations.

- **Setup (`0x1181306c`).** With PSC1 idle and module 10 reporting enabled,
  the stock helpers select the pins, map event `0x2b` and enable INT7.
  Relative to SPI1, `+0x50` is SPIFMT0 (written with `0x2ff0f`) and `+0x4c`
  is SPIDEF (1). SPILVL (`+0x0c`) and SPIINT0 (`+0x08`) both get `0x100`.
  Setup starts a transfer and clears the 16-bit count, float mean and
  ready flag, not the index, phase or ring contents.
- **Dispatch (`0x11812e20`).** INT7 clears the event before reading INTVEC1.
  Only `0x24` and `0x25` in the byte sweep give `word >> 1 == 0x12`
  (receive full). The latter sets a reserved bit. The handler writes zero
  to SPIDAT0 before reading SPIBUF. With scope active it replaces the
  saved vector code with the raw input, clears readiness and skips the ring.
- **Sampling.** Outside scope, the halfword at `0x11835e60` indexes 16 words
  at `0x11833348`. The count at `0x11835e64` runs through 10,000, then resets
  and toggles bit 1 at `0x11835e62`. That bit selects a set or clear write
  to GPIO bank pair 6/7, bit 25 (GP7[9], board net LED1). While set, **each**
  receive reads all eight pairs including the newest entry, stores the
  float mean at `0x11835e68` and sets `0x11835e6c` to 1. Otherwise both
  fields hold their values.
- **UART check.** The probe keeps the ready flag in the same RAM and runs
  [meter polls](#executing-the-two-meter-polls) outside scope with fixed AGC
  inputs. The low byte changes from `ff` to `9a` when averaging starts, stays
  `9a` when it stops and returns to `ff` after a scope receive. This tests
  the gate, not the intervening AGC calculation or a physical voltage.

**Execution boundary:** The [probe](../tests/ghidra/C674xProbe.java) uses
memory-backed peripherals and the same return substitution as INT6. The
packet scheduler explores an infeasible short loop that collides with a
post-loop instruction. After the branch's five idle cycles the probe checks
that B0 is already 7, then starts a separate schedule that repeats that
load unconditionally. The graph-closing return is never executed. The
stock loop, arithmetic, stores and register restore run on the shared state.
Only the disposable import changes. The [oracle](../tools/dsp_spi_model.py)
checks ordered accesses, the entire ring, state and meter replies with two
register seeds. The default run advances the counter to 9,984 in each
phase and replaces all 16 slots before the transition. Add `--full-spi` to
[the stock check](#executing-the-command-table-initializer) for 20,003
consecutive non-scope samples without advancing the count artificially.

## MAIN ↔ DSP UART0 protocol & parameter register bank (`uart-link.tsv`)

`dsp_uart0_setup` (`0x11817200`) configures UART0 (`0x01c42000`) for 8N1 (`LCR = 3`, divisor `0x012c` = 300) with 32-byte circular TX (`0x11833222`) and RX (`0x11833248`) buffers.

`dsp_uart0_cmd_task` (`0x1180eb20`) drives a 3-state byte parser (`dsp_cmd_parser_state` `0x11832008`) backed by a **128-entry `uint16_t` register bank** at **`dsp_reg_table` (`0x1183200c`)** indexed directly by **`opcode & 0x7f`** (`address = 0x1183200c + 2 * (opcode & 0x7f)`), gated by a 128-entry write-enable mask **`dsp_reg_valid_mask` (`0x1183210c`)** initialized by `dsp_cmd_table_init` (`0x1180ef84`).

The following applies once the link is ready. Either the [version request](#executing-the-uart0-command-parser) or the [tenth timer tick](#executing-timer2-startup-and-int4) can open the link.

- **1-byte polls (`opcode >= 0x80`):**
  - `0xf0`: sets `dsp_link_ready` (`0x1183220c = 1`) and replies `[0x05, 0x02]` (DSP version `02-05`).
  - `0xa1`: calls `dsp_smeter_update` (`0x118080a8`) and replies with the 2 bytes of `dsp_reg_smeter` (`0x1183204e`, slot `0x21`).
  - `0xa5`: calls `dsp_tx_proc_meter_update` (`0x11809f80`) and replies with the 2 bytes of `dsp_reg_tx_comp_meter` (`0x11832056`, slot `0x25`).
  - `0xa2` (and any other poll): returns the 2 bytes of `dsp_reg_table[opcode & 0x7f]` (`dsp_reg_a2_status` `0x11832050` for `0xa2`, populated by the [CW zero-beat FFT analyzer](#executing-cw-zero-beat) `dsp_cw_zerobeat_fft_run` `0x1180e560`; slot `0x23` `dsp_reg_ctcss_status` `0x11832052` is written by `dsp_ctcss_detect` `0x1180fca4`).
- **3-byte commands (`opcode < 0x80`):** Latches `[opcode, arg_lo, arg_hi]`, writes `(arg_hi << 8) | arg_lo` into `dsp_reg_table[opcode]` **only when `dsp_reg_valid_mask[opcode] != 0`**, and always queues `0x06` ACK via `dsp_uart0_tx_push` (`0x1180f2e0`).
- **Async notifications:** `dsp_uart0_cmd_task` also sends 2-byte `[0xc7, status]` notifications back to MAIN for DVS voice-memory state transitions.
- **Resolution of open MAIN → DSP opcodes from [MAIN DSP protocol](main-dsp-protocol.md):**
  - **`0x3d` (`dsp_reg_agc_atten`, `0x11832086`):** Write-enabled and read directly inside `dsp_agc_update` (`0x11807a48`) alongside `0x3c` (`dsp_reg_agc_enable`) and `0x3e` (`dsp_reg_band_gain`), forming the [power argument](#executing-rx-agc-initialization-reset-and-command-caches) `(val - 0xff) × 0.025f` for `c6xabi_pow10f` (`0x118151ac`).
  - **`0x39`, `0x3a`, `0x3f`, `0x49`:** Cleared (`0`) in `dsp_reg_valid_mask` (`0x1183210c`) — DSP `02-05` sends `0x06` ACK and ignores their payloads.
  - **`0x52` (`dsp_reg_cmd_52`, `0x118320b0`):** Write-enabled (`1`) in `dsp_reg_valid_mask` (`0x1183210c`); see [what reads the slot](#what-reads-slot-0x52).

### Executing UART0 startup and INT6 routing

**Enabling INT6 is not the same as setting global interrupt enable.**
The [stock probe](#executing-the-command-table-initializer) executes
`dsp_intc_init` and `dsp_uart0_setup` **separately** on DSP `02-05` (`cpu`).
The [caller window](#executing-the-startup-interrupt-window) checks where
`dsp_main` itself writes CSR, without running these two bodies inline.

- **Earlier INTC call (`0x11815d84`).** From ISTP `0x1181fc00`, CPU IER
  `0` or `0xa5d2` and IFR `0` or `0xdeadfff7`, it returns ISTP `0x11802000`,
  IER `2` (NMI enable) and IFR `0` or `0xdead0007`. The three control
  writes target ISTP, ICR and IER. The pinned C6000 model applies the
  ICR mask to IFR bits 15:4, not to CSR.GIE. Neither the decoded operations
  nor the packet schedule has a CSR write. Across all ten packets and five
  return delay cycles, CSR stays at its input value (`0` or `0x20001111`).
- **Hardware call (`0x1180f1e0` from `0x11817200`).** The stock PSC helper
  requests state 3 for PSC0 module 9 and writes 1 to PTCMD. The immediate
  case supplies PTSTAT `0` and MDSTAT9 `3`. The delayed case supplies
  PTSTAT `0x40000003 → 0x40000002`, then MDSTAT9 `0x8302 → 0x8323 → 0x8303`.
  Only then does the code replace PINMUX3 bits 23:16 with `0x22`, preserving
  the other bits on zero and all-ones inputs. Relative to UART0 `0x01c42000`,
  it writes `0x6001` as a halfword at `+0x30`, then bytes to MDR (`0`),
  DLL (`0x2c`), DLH (`1`), LCR (`3`) and FCR (`7`, then `1`). Both accesses
  at `+8` are writes, not IIR reads.
- **Routing and return.** Setup maps event `0x26` to INT6. INTMUX1 changes
  from `0` to `0x00260000` or `0xc2f75619` to `0xc2a65619` (bit 23 survives).
  CPU IFR bit 6 is already clear on entry to the enable helper. At
  [ring initialization](#executing-the-uart0-ring-initializer), CPU IER
  has gone from `0x92` to `0xd2` or stayed `0xa5d2`. UART IER gets byte `1`.
  Setup writes a zero byte to THR, then reads **RBR at that same address**.
  The supplied `0x7f` or `0x83` is in A4 at return; both queues remain empty.

The [stock report catalog](../data/dsp-reports.toml) sends the `core`
shard's 1,354-byte `uart-startup` report to the
[TypeScript checker](../tools/dsp/uart-startup.ts). It checks ordered
peripheral accesses, arguments, links and control state for both scratch
seeds. The [synthetic tests](../tests/dsp/uart-startup.test.ts) pin the order,
boundaries and bytes of all six records and reject changes to register
accesses, return state and ring data. The packet compiler cannot nest
`CALLP`, so setup runs the hardware and ring initializers as separate stock
schedules on the same state. Only those two return edges in the outer
schedule are supplied. The probe checks five idle cycles before each call
target, the actual continuations, stack and returns. It does not run the
whole boot sequence, simulate a PSC timeout, determine the UART clock or
baud rate, or show interrupt delivery or serial traffic on hardware.

### Executing the UART0 command parser

The [stock-image probe](#executing-the-command-table-initializer) runs
`dsp_uart0_cmd_task` at `0x1180eb20` from entry through return (`cpu`).
It uses the stock table and ring initializers, fills each register with a
distinct test value, and supplies RX bytes directly to the ring. Each of
two trials starts with a different register seed and keeps RAM across 790
calls. After each call the check compares the parser latches, all 128
words, which slot was written, link and notification state, meter dispatch
and ordered UART stores. The transmitter is always ready.

- **Link down:** Each of the 255 non-version bytes latches as an opcode
  without advancing the parser or sending a reply. `0xf0` opens the link
  and returns the version. This isolates the parser from the startup
  countdown. The [simulator responder](https://github.com/rwjblue/ft891-sim) accepts
  commands without waiting for that handshake.
- **Link up:** Each four-byte burst contains a write and its matching poll.
  The task consumes one byte per call. The two payload bytes can have bit
  7 set without starting a poll. The third byte triggers an ACK for all 128
  commands, but only 53 write their slot. The 75 disabled words retain their
  original values. Poll `0xf0` returns the version even after a write to
  slot `0x70`. Only `0xa1` and `0xa5` dispatch to meter helpers.
- **Mask controls:** After the sweep, setting the mask for `0x52` to zero
  blocks the store. Setting the mask for `0x49` to `0x8000` permits one.
  Both still get the same ACK. The probe restores both masks afterward.
- **Empty ring:** With a partial write pending, incoming bytes take priority
  over the injected DVS notifications. An empty call emits four `0xc7`
  pairs in status-class order `0x10`, `0x30`, `0x20`, `0x40`. A second
  empty call sends nothing. Two separately seeded pending notifications
  at `0x11832214` and `0x11832218` send only with the TX flag set. Neither
  case loses the partial write. [INT5 posts those words](#following-dvs-repeats-from-int5-to-uart0) in a separate check.
  Injecting parser state 3 instead drops the
  next byte and restores state 0.

**Execution boundary:** The [packet schedule](../tests/ghidra/C674xProbe.java)
keeps the parser, register-save helper, RX pop and TX push together. The
final call saves its continuation in A3, but the register-restore helper
returns through the caller's saved B3. After the call's five idle cycles,
the probe switches to a separately compiled stock restore schedule and
checks the return and stack. A temporary self-loop closes the compiler's
graph at that boundary and never executes. In the disposable import, two
synthetic meter returns leave the supplied words in place. No meter math,
DVS producer, interrupt delivery or physical UART timing is tested in that
sweep. The [meter check](#executing-the-two-meter-polls) goes further.

### Executing the two meter polls

A separate [probe](#executing-the-command-table-initializer) runs the
stock parser with its S-meter and COMP routines, rather than leaving
supplied words in the two slots. It compares the helper inputs, the fields
written, both meter slots and the ordered UART stores for **301 polls per
seed**. The values below are raw DSP replies, not calibrated meter units.

**RX (`0xa1`).** The two early exits are different. With the scope active,
`dsp_smeter_update` writes `0xff` to the local level at `0x11832fd6`. With the
scope inactive and a zero input at `0x11832fe8`, it skips even that store.
Both return the previous slot word and leave the cache alone.

Otherwise the routine passes the product of floats at `0x11832fe8` and
`0x11832fb0` to the logarithm. With `offset` from `0x11832fc0` the input to
the stock integer conversion is `2 × (offset − 20 × log10(product))`.
In the tested range the low byte is 255 minus the truncated integer for
0 through 255, or zero for integers outside that range. The sweep checks
every output code and the boundaries: −0.75 truncates to zero and produces
255, while −18.5 and 256.25 both produce zero.

A clear SPI1 sample-ready flag forces the low byte to `0xff` even after
conversion. The low byte of the halfword at `0x11832fd4` supplies the high
byte. The [AGC tail](#executing-the-epwm1-compare-path) writes this field;
this poll test seeds it independently. The routine stores the packed word
in both the cache and slot `0x21`.
With product 1, offset 50.75 and source word `0x1234`, the UART sends
`ff 34` without a ready sample and `9a 34` with one. [INT7](#executing-spi1-and-int7)
can stop averaging without clearing that flag.

**TX processor (`0xa5`).** Starting at count zero, the first four polls
truncate the held float at `0x11832b80` into slot `0x25`. The fifth poll
resets the count, floors the gain at `0x11832b74` to 0.01 for the logarithm,
resets that gain field to 1 and stores `abs(20 × log10(gain))` as the new
held value. It replies with the new integer immediately. A held value of
3.75 and gain of 0.25 produce four replies of 3 followed by 12. Gains of
0, 0.005 and 0.01 all produce 40.

**Boundary:** At each meter call, the parser's five idle cycles drain the
pipeline. The probe executes a separate schedule with the same CPU state,
checks the link and stack, then resumes through the parser's return stub.
The packet compiler rejects a possible change between repeated source
reads inside `c6xabi_log10f` (`0x11815500`). The probe checks the actual
argument and supplies `StrictMath.log10` rounded to single precision. It
does **not** execute the stock logarithm or establish its rounding, audio
input levels or hardware calibration. The `core` shard reads the raw
24,682-byte `meters` report once and passes it unchanged to the [restricted
TypeScript checker](../tools/dsp/meters.ts), which requires all 602 polls.
The [offline tests](../tests/dsp/meters.test.ts) pin the synthetic report
hash and preserve the former Python checker's rejection cases.

### Executing the UART0 interrupt handler

The [DSP probe](#executing-the-command-table-initializer) enters
`dsp_isr_int6` at `0x1180f454` with scripted peripheral reads. It runs the
stock event-clear and TX drain helpers in the same schedule. Each entry
writes `0x40` to `EVTCLR1` (`0x01800044`, event 38) **before** reading the
interrupt identification register (IIR). Bit 0 set ends the loop. Otherwise
the low nibble selects an action, then the handler reads IIR again.

| IIR low nibble | Observed action |
| --- | --- |
| `0x4` or `0xc` | Read one RBR byte into the RX ring, wrap the tail modulo 32 and increment the count. |
| `0x2` | With TX data queued, read LSR and send one byte if THRE is set. With an empty queue, skip the LSR read. |
| `0x0` or `0x6` | Read modem status (MSR) or line status (LSR), respectively. No queue change. |
| `0x8`, `0xa` or `0xe` | Read IIR again without another UART access in between. |

The sweep supplies all 256 initial IIR bytes, including combinations the
peripheral may never produce. Its 32 receive causes fill the ring without
any pops. **A 33rd byte overwrites slot 0, leaves the head at 0 and advances
the tail to 1. The count becomes 33, not 32.** This describes the forced
backlog, not whether the radio ever reaches it.

A separate exchange starts both empty rings at slot 31 and keeps their RAM
across the handler and [parser](#executing-the-uart0-command-parser):

1. One INT6 entry queues `f0 52 32 00 d2` from RBR. These are a version
   request, the startup write and a probe-supplied poll.
2. Five task calls consume the five bytes. With THRE clear, the first reply
   enables TX interrupts and all five reply bytes stay queued.
3. A blocked TX interrupt sends nothing. Two more entries with two and three
   ready causes write `05 02` (version), `06` (ACK) and `32 00` (readback) to
   THR in order. The last byte clears busy and restores receive-only IER.
   A further TX cause in that entry sends nothing.

**Execution boundary:** With two register seeds, the check compares the
complete 80-byte ring block, slot `0x52` and the touched register after each
step, plus ordered handler I/O and parser port writes. The pinned scheduler
cannot resolve the final IRP branch. In a disposable import the probe
substitutes a B3 branch with the same delay window and restores the original
word after compilation. It checks the saved registers, stack and captured
branch target but never follows it. Vector dispatch, interrupt return and
re-enable, UART timing and delivery on hardware remain untested.

### What reads slot 0x52?

[MAIN sends it at startup](main-dsp-protocol.md#startup-command-0x52).
The [executed initializer](#executing-the-command-table-initializer)
enables writes at mask address `0x118321b0` and **already sets the slot at
`0x118320b0` to `0x0032`**. The startup command repeats this default.
The [INT6 exchange](#executing-the-uart0-interrupt-handler) checks that the
parser still writes both bytes on receipt of the high byte. Starting the
slot at `0xd00d` instead also ends at `0x0032`. A generic `0xd2` poll
returns that word low byte first. The probe supplies the poll; no MAIN
request for it has been observed. Readback demonstrates storage, not an
audio or control function for the value.

The six [TX EQ update sites](#executing-the-three-band-tx-equalizer)
calling `0x118110b0` cover slots `0x5c`–`0x64`, not `0x52`. No direct
reference to either byte at
`0x118320b0`–`0x118320b1` appears in the DSP 02-05 reference index.
That index also misses known consumers of `0x55` such as the passband
update at `0x11813164`. [Executing that update](#executing-tx-passband-setup-and-the-shared-af-resets)
confirms reads of `0x51` and `0x55` without a read of `0x52` in the tested
cases. The [per-block passband check](#executing-tx-passband-selection-per-block)
also runs without reading `0x52`. Changing the stored word in
[paired UART trials](#following-uart-writes-into-the-tx-passband) did not
change their outputs or history. The [RX frame windows](#executing-the-rx-frame-handoff)
also check both bytes against a live mode control. [AM sample processing](#executing-the-am-receive-envelope)
reads neither byte in 20 complete blocks, nor does the [SSB path](#executing-ssb-receive-quadrature)
in 52 blocks. The [FM AF and CTCSS tap](#executing-fm-af-and-the-ctcss-tap)
windows also leave the slot untouched, including a paired wrap test.
**No processing consumer found** does not mean that the DSP ignores the command.

### Executing the command-table initializer

Run `mise exec -- python -m tools.check_dsp_execution /path/to/AH065_V0205.bin`
with the [verified decoded L2 image](sources.md#decoding-local-main-panel-and-dsp-images)
and pinned Ghidra install. The [probe](../tests/ghidra/C674xProbe.java)
executes the stock initializer at `0x1180ef84` and its memory-clear helper at
`0x11816780` as one C6000 packet schedule. Entry starts with a drained
pipeline, fixed stack, link and near-data registers and two different sets
of scratch registers. Destination RAM is not prefilled. Uninitialized reads,
unexpected writes or a bad return fail the check.

At the helper return, 537 of 538 bytes have been written; the final byte
is visible at the next checked packet. All 128 initialized mask halfwords
match [the responder's acceptance decisions](../tests/ghidra/dsp_write_model.rs):
53 enabled and 75 disabled. This `cpu` result covers initialization only.
The UART receiver, peripheral timing, interrupts and audio path did not run.
Only the aggregate comparison leaves the temporary project.

Restricted TypeScript replays the `core` shard's
[`result`](../tools/dsp/core-result.ts) and [`commands`](../tools/dsp/uart-commands.ts)
records without duplicate Python replay. The runner reads each file once,
with raw lengths derived from the [catalog](../data/dsp-reports.toml).
The 43,234-byte `result` starts with a 128-byte write-enable mask. Python
compiles and runs the public C model, compares all 128 enables slot for slot,
and prefixes the validated `result` mask to the unmodified 455,268-byte
`commands` file in memory. Both TypeScript checks require the public C
model's mask fingerprint and 53 model enables for stock qualification;
the alternating test mask cannot satisfy it. The runner also reads the raw
49,238-byte `interrupts` file once
and passes it unchanged to the [restricted TypeScript checker](../tools/dsp/uart-interrupts.ts),
which requires all 532 records. The [offline tests](../tests/dsp/uart-interrupts.test.ts)
pin the synthetic report hashes and preserve the former Python checker's
rejection cases.

### Executing the UART0 ring initializer

The [same probe](#executing-the-command-table-initializer) runs DSP 02-05
at `0x1180f254` through both calls to the stock fill helper (`0x11816780`).
Neither queue is preloaded. With both register seeds, the routine writes
the entire 80-byte block at `0x11833218` and sets the low byte of UART0
IER (`0x01c42004`) and its RAM shadow to 1 (receive only).

Both 32-byte buffers contain `0x5a` throughout, but **both queues are
empty**: each head, tail and count is zero, as is the TX busy flag. The
only other writes are eight stack bytes. This is a `cpu` check of the
initializer's stores, not evidence of an interrupt or a byte on the wire.

### Executing UART0 replies

A reply does not always wait for an interrupt. The [probe](#executing-the-command-table-initializer)
runs DSP 02-05's push (`0x1180f2e0`) and drain (`0x1180f100`) routines with
synthetic bytes and line status. Each trial starts empty and keeps the TX
state across six isolated calls. The checks cover all 32 starting positions
with two register seeds, including a two-byte reply that wraps from slot
31 to slot 0.

| Call | Holding register empty (THRE) | Result |
| --- | --- | --- |
| Push while idle | Yes | Enable TX interrupts, write one byte to THR, then restore receive-only interrupts. |
| Push while idle | No | Queue one byte, mark TX busy and enable TX interrupts. |
| Push while busy | Yes | Queue a second byte without touching either port. |
| Drain | No | Keep both bytes queued. |
| Drain | Yes | Write the first queued byte, leaving TX busy. |
| Drain | Yes | Write the last byte, clear busy and restore receive-only interrupts. |

After each call the probe compares the entire TX block and **ordered**
byte stores to THR (`0x01c42000`) and IER (`0x01c42004`). Checking only final
IER would miss the first call's transient enable. This `cpu` evidence covers
the queue routines, not the command parser, full-ring behavior, interrupt
delivery or UART timing.

### Executing UART0 receive pops

The [probe](#executing-the-command-table-initializer) runs the stock DSP
02-05 routine at `0x1180f3f4` (`cpu`). It starts with a full, synthetic
32-byte ring at each possible head position, drains it, then tries one
more pop. No ISR supplies bytes between calls. With two register seeds,
that gives 2,112 calls and covers every head at every occupancy.

- Full and empty rings both have **head equal to tail**. A full ring
  returns its oldest byte. The empty call returns −1 without writing RAM.
- All 256 byte values come back unsigned, including 255. A successful pop
  writes only the head and count. The head wraps from 31 to 0; the tail
  and data stay put.

The empty path needs the [conditional return decoder correction](ghidra-decomp.md#pinned-ghidra-toolchain).
This check stops at the return value. It does not run the command parser
or establish how the UART handles an overrun.

## RX IF filter bank and `CW → SSB → CW` mode switching (`filters.tsv`)

Tracing DSP `02-05`'s RX IF filter pipeline (`0x118024d0`–`0x11803a0c`) directly answers the DSP-side static question from [CW WIDTH across mode switches](studies/cw-width.md):

1. `dsp_rx_if_filter_init` (`0x11803a0c`) zeroes the `0x7e0`-byte filter state block at `0x1182db8c` and sets the active mode, cached shift and 10-entry per-mode cached width array `dsp_rx_filter_cached_widths` (`0x1182db8e`) with sentinel `999` (`0x3e7`).
2. [`dsp_rx_if_filter_run`](#executing-the-rx-if-dispatcher) (`0x118037ec`) compares signed `dsp_reg_rx_mode` (`0x1183206e`, opcode `0x31`) to unsigned `dsp_rx_filter_active_mode` (`0x1182db8c`). On inequality it calls **`dsp_rx_if_filter_mode_change` (`0x11802f04`)** and reloads the latch.
3. `dsp_rx_if_filter_mode_change` (`0x11802f04`) reads `0x31` unsigned and latches `min(command, 9)`. It **writes `999` (`0x3e7`) into `dsp_rx_filter_cached_widths[new_mode]`** (via a parallel execute packet at `0x11802f60`–`0x11802f66`, which requires reading the parallel packet semantics rather than default sequential C lifting) and zeroes the filter delay lines.
4. Immediately afterward, `dsp_rx_if_filter_run` dispatches on the active mode (`0x1181ebe4` switch table):
   - LSB (`0x32` → `dsp_rx_if_filter_lsb_width` `0x11802718` → `dsp_rx_if_filter_ssb_build` `0x118024d0`)
   - USB (`0x33` → `dsp_rx_if_filter_usb_width` `0x11802698` → `dsp_rx_if_filter_ssb_build` `0x118024d0`)
   - CW (`0x34`), RTTY (`0x35`), DATA (`0x36`) → `dsp_rx_if_filter_cw_rtty_data_build` (`0x118028a0`)
   - AM (`0x37` → `dsp_rx_if_filter_am_width` `0x11802c68`), FM (`0x38` → `dsp_rx_if_filter_fm_width` `0x11802798`)
5. **Implication for `CW → SSB → CW` (`stock-binary`):** [Mode change](#executing-the-rx-mode-change) preserves `dsp_reg_cw_width` (`0x11832074`) but invalidates the incoming cached width with 999. In the [separately checked CW arm](#executing-cw-rtty-and-data-rx-if-selection), that cache value and a retained code 0–16 trigger a rebuild when the comparison is enabled, without a new `0x34` write. The complete transition and [physical passband](studies/cw-width.md#receive-only-bench-card--still-open) are separate questions.

### Executing the RX IF dispatcher

The [stock packet probe](#executing-the-command-table-initializer) starts
DSP `02-05` `dsp_rx_if_filter_run` (`0x118037ec`) with a drained pipeline,
supplied `0x31` and near-data halfwords, and a sample pointer that is not
dereferenced. The entry code and linked mode-change helper execute in one
schedule (`cpu`). Two register seeds run the same 27 commands, retaining
live active mode and cached widths across calls but supplying fresh
nonzero history before each call.

The [TypeScript checker](../tools/dsp/rx-if-dispatch.ts) checks **54 dispatches,
30 linked mode-change calls and 52 switch-table reads**. The cases cover
CW-U → USB → CW-U, unchanged controls for every valid mode, and four
out-of-range command words. A miss invalidates only the selected width
cache and clears history; an unchanged mode skips the helper and preserves
both. Supplied `0x0105` routes as clamped mode 9, not as AM (5). With both
the command and the latch supplied as 999, the direct default branch skips
the switch-table read. The report checks the ordered reads, call link,
table index and destination, entry saves, and cache and history snapshots;
the probe also checks the write footprint, including same-value stores.

For the indirect branch, the scheduler uses a B3 stand-in to model the
branch delay; original B1 branch p-code supplies the captured target and
the transfer. Neither that destination nor the default graph closer
executes. This is separate from the direct width-selector, switch-arm and
sample-application checks. No UART parsing, coefficient selection, sample
processing or dispatcher epilogue runs in these windows. They establish no
full RX transition, menu behavior, physical passband, timing or on-radio
result.

### Executing RX IF and scope initialization

The [stock probe](#executing-the-command-table-initializer) executes two
startup routines through return, including one call each to the real
`dsp_memset`. The `rx` shard requires the [restricted TypeScript checker](../tools/dsp/rx-reset.ts)
to validate all 24 records from one bounded read of the 77,364-byte `rx-resets`
report. It compares ordered reads and writes separately from the final bytes.
Offline tests check the TypeScript-generated fixtures against the [Python model](../tools/dsp_rx_reset_model.py).

- **RX IF** (`0x11803a0c` up to `0x11803a74`, exclusive): clear 2,016
  bytes from `0x1182db8c`. The helper writes a word to reach eight-byte
  alignment, then 250 doublewords and twelve bytes. The caller writes
  **999 to the active mode as well as all ten cached widths**. The
  remaining 1,994 bytes stay zero. This differs from a mode change,
  which invalidates only one width and latches a real mode.
- Three more writes fall outside the block. Cached shift at `0x11835dfc`
  gets a **halfword** 999, leaving the next two bytes alone. The shift
  in Hz at `0x11835e00` gets a zero word and ready at `0x11835e06` a zero
  halfword. Neither the intervening width selector nor the following
  last command mode is reset here. The sequential C lift misses the
  active-mode sentinel and suggests a zero shift cache. The store trace
  and final halfwords agree on 999 for both.
- **Scope** (`0x1180e500` up to `0x1180e518`, exclusive): twelve
  doublewords and eight bytes clear `0x118329d0..0x11832a37`. Both the
  active flag at +2 and the output sample at +86 are inside those 104
  bytes. The latter is not a separate buffer after the clear.

For each routine, two register seeds and three RAM patterns each get
two consecutive calls without reseeding (24 calls total). Even the
second call repeats the stores. The checks cover the neighboring FM
pointers and stage table or the scope and TX SSB coefficients, plus
the near-data fields and stack traffic. The access sizes describe the
executed model, not bus transactions. These isolated calls do not run
the boot dispatcher, filter builders, scope tap or hardware.

### Executing the RX scope gain update

In DSP `02-05` ([decoded stock fingerprint](../data/stock-2022-12.toml)),
INT5 calls `dsp_scope_gain_update` at `0x118040b0` with the RX IF staging
pointer. The caller branches on its return before the ordinary RX filter
calls. This call site is static evidence; the `rx-scope-gain` report in the
stock `rx` shard calls `0x1180e0d0` in isolation (`cpu`). It starts from
supplied RAM and runs through return, not through the [scope initializer](#executing-rx-if-and-scope-initialization),
UART service, INT5 or the downstream scope reader.

- **Command and state.** The unsigned comparison of slot `0x70`
  (`0x118320ec`) uses the entire cached halfword at `0x118329d0`. On a
  change it rereads the slot, latches `word & 0xf000` as the active flag,
  `word & 0x0f00` as the bank selector, and the low eight bits separately.
  Even a change with the flag still clear writes 23 to `0x11832a34`.
  A cache hit skips those writes and tests the retained active flag. An
  inactive call returns 0 without entering the sections or overwriting
  the previous output sample.
- **Active setup.** On an active change, a zero bank selector chooses
  four sections; a nonzero selector chooses five. Setup stores the
  numerator pointer, RMS scale and denominator pointer, in that order,
  then clears 48 history bytes at `0x118329e0`. It reads the latched gain
  as a **signed byte**, multiplies it by binary32 `0.05`, and widens the
  rounded product for the call to `c6xabi_log10_d`, the mapped
  [base-10 exponential helper](#executing-the-double-precision-splitter).
  The probe supplies the result at the call boundary rather than executing
  the helper. The caller narrows it to binary32 and saves it as the output
  correction. An active cache hit retains this setup but still processes a
  block.
- **Active output.** The probe checks the section pointers, history
  pairs and 32-sample call arguments in order, without running the
  sections or loading their coefficient tables. It supplies the last
  section's 32 samples. The caller reads them in pairs, forms the
  binary32 mean square and calls the linked stock square root. It
  multiplies the root by the bank scale and passes the product to the
  single-precision log call, even on the tested zero block. With this
  log result also supplied, the caller computes `20 × log`, adds 80,
  then multiplies by 1.25 and adds 0.5, rounding each step to binary32.
  It clips to `0..127` **before** multiplying by the correction and
  truncating toward zero. The output halfword is the low 16 bits of
  `0x7ffd − 256 × truncated_level`. The active return is 1, including
  when the stored active flag is `0x8000`.

The [checker](../tools/dsp/rx-scope-gain.ts) compares all 24 calls across
two command sequences: cache hits, inactive changes, enable, active
bank changes, disable and re-enable. It checks ordered state and block
accesses, including repeated clears and both clip stores, plus final
state and neighboring guard bytes. The stock save/restore and square
root paths run; the double-precision exponential helper, single-precision
log and section bodies do not. The supplied inputs establish neither a full
scope chain nor any interrupt behavior, timing, physical response or
on-radio result.

### Executing RX IF width selection

**A matching cached width does not stop a direct selector call.** The
[stock probe](#executing-the-command-table-initializer) enters each DSP
`02-05` selector separately (`cpu`), not through the dispatcher. The entry
point determines which command halfword to read. The active mode at the
supplied state pointer `A4` determines **where to store** the selected
index: `A4 + 2 + 2 × mode`. None of the four reads the old slot. All four
also write the index to `0x11835e04` and set ready at `0x11835e06` to 1.
This is separate from [invalidating an incoming slot on a mode change](#executing-the-rx-mode-change).

| Direct entry | Command halfword | Index on tested words | Calls |
| --- | --- | --- | ---: |
| USB `0x11802698` | `0x33` at `0x11832072` | 0–20, higher → 20 | 94 |
| LSB `0x11802718` | `0x32` at `0x11832070` | 0–20, higher → 20 | 94 |
| FM `0x11802798` | `0x38` at `0x1183207c` | 0 or 1, higher → 1 | 56 |
| AM `0x11802c68` | `0x37` at `0x1183207a` | 0–3, higher → 3 | 76 |

**USB and LSB.** Each reads its selected binary32 center twice, from
`0x1182d038` (USB) or `0x1182cfe0` (LSB). The center goes to `A4 + 24`,
its scaled step to `A4 + 28`. Rounding to binary32 at each `f`, the step
matches `f(f(center × f(1/96000)) × f(2π))`. The offset pointer at
`0x11835df8` becomes `0x1182d270` or `0x1182d218`, respectively. At the
shared builder `0x118024d0`, `A4` still points to the state and `B4` holds
the **limited** index. The links are `0x11802710` and `0x11802790`.

**FM and AM.** Both refresh two banks at `A4 + 36` and `A4 + 1024`:
a halfword section count at bank offset 0, numerator and denominator
pointers at +4 and +12. They do not read the denominator coefficients.

- FM code **2 selects row 1**, not the third row present in the initialized
  tables. Both selected rows have seven sections. Before clearing history,
  FM reaches the stage loader `0x11802320` with the state in `A4`, the
  second bank in `B4`, `0x1182db70` in `A6` and link `0x1180281a`.
- AM selects 24 sections for index 0 and 15 for 1–3. It checks each
  bank's **previous numerator pointer** at +8 independently. A match leaves
  the triples at +16 untouched, even when seeded with unrelated data. On
  a miss it saves the new pointer, copies the first three numerator words,
  then wraps each remaining word between two binary32 ones. No helper is
  needed. With both counts seeded to 15, tests match neither, either or
  both pointers for row 0 or 2. Even a change from 15 to 24 sections does
  not force expansion when the pointer matches.
- Both selectors clear the words at `A4 + 32`, `+1020` and `+2012` and
  three 384-byte ranges: `A4 + 628`, `A4 + 1616` and the **fixed** table at
  `0x1182e370`. The clears still occur on pointer hits.

**Bounds.** The [Python oracle](../tools/dsp_rx_if_width_model.py) checks
ordered accesses, helper entries and guarded final state on 320 calls.
Two register seeds cover each row, one past the last selected index,
`0x0100`, 999, `0x7fff`, `0x8000` and `0xffff`. Additional width-1 pairs
set each slot 0–9 to 1 or 999, using `A4 = 0x1182db8c` or a synthetic
copy 4096 bytes higher. The [standalone TypeScript model](../tools/dsp/rx-if-width.ts)
checks final effects with [synthetic tables](../tests/dsp/rx-if-width.test.ts).
The builder and loader **return immediately** in the disposable import:
no helper body runs and no result is supplied. Two idle advances after
selector return retire the last store (SSB ready or the AM/FM word at
`+1020`). These calls do not test dispatcher cache decisions, CW rebuilding,
filter response, menu limits, timing, continuous processing or hardware.

### Executing the SSB builder and RX IF stage loader

**The SSB builder uses two width indices.** The [stock probe](#executing-the-command-table-initializer)
enters DSP `02-05` at `0x118024d0` with a state pointer in `A4` and a
width in `B4`. Supplying different values for `B4` and the cached width
separates their effects (`cpu`). Offsets below are bytes from `A4`.

- `B4` indexes `0x1182d090`. The builder reads that entry twice, stores
  its value at `+1012` and its step at `+1016`.
- The mode halfword at `+0` selects the **cached** width at `+2 + 2 × mode`.
  That width indexes both the reference table at `0x1182d0e8` and the
  offset table supplied through `0x11835df8` (`0x1182d270` for USB or
  `0x1182d218` for LSB). The reference goes to both `+2000` and `+2004`,
  its table address to `0x11835df4`.
- The builder copies the `0x41` halfword at `0x1183208e` to `0x11835dfc`
  and stores ten times its **signed** value as binary32 at `0x11835e00`.
  The step at `+2008` uses `reference − offset + scaled shift`, not the
  unadjusted reference. Both steps match `f(f(x × f(1/96000)) × f(2π))`
  with `f` rounding to binary32. Neither the selector at `0x11835e04` nor
  the ready flag at `0x11835e06` participates.

**The builder writes the descriptors. The loader expands numerators.**
For both modes the builder sets a halfword count of 12 and the following
pointers before calling `0x11802320` with the same `A4`. At this real call
(link `0x11802620`), `B4` holds the adjusted value for the second step,
not the incoming width or a bank pointer.

| Bank | Numerator at bank +4 | Denominator at bank +12 |
| --- | --- | --- |
| `+36` | `0x1182d448` | `0x1182d480` |
| `+1024` | `0x1182d608` | `0x1182d640` |

Each bank has its own saved numerator pointer at bank `+8`. A match skips
both the count read and the expansion, even with stale triples. On a miss
the loader saves the new pointer and copies the first three words to bank
`+16`. Each subsequent triple contains binary32 one, the next source word
and one. Neither routine reads the denominator coefficients. After the
loader returns, even on two hits, the builder clears 384 bytes each at
`+628`, `+1616` and the fixed address `0x1182e370`, plus three words at
`+32`, `+2012` and `+1020`. The last store retires during the two idle
advances after return. Direct loader calls do not clear history.

The [Python oracle](../tools/dsp_rx_if_stages_model.py) compares ordered
accesses, loader entries and guarded RAM with two register seeds and state
at `0x1182db8c` or 4096 bytes higher. The **116 builds** include rows
0–20 for modes 0 and 1, then mismatched argument/cache pairs `20/0` and
`3/19` with the offset pointers swapped, signed shifts including both
extremes and all four pointer hit combinations. **32 direct loads** use
supplied FM-style seven-section descriptors or mixed one- and 12-section
counts. The FM-style trials supply `B4 = A4 + 1024` and `A6 = 0x1182db70`.
The mixed pairs still use both banks with `B4` zero and `A6` all ones.
The [standalone TypeScript model](../tools/dsp/rx-if-stages.ts) checks
final RAM with [synthetic tables](../tests/dsp/rx-if-stages.test.ts).

These are separate from the [320 direct selector calls](#executing-rx-if-width-selection),
which stop the shared helpers at entry. Here the builder and loader run
through return with supplied controls and no substitutes. The width
selectors, dispatcher, sample cascade and UART do not run in these windows.
They establish no physical bandwidth, menu limits, timing, continuous
operation or hardware behavior.

### Executing CW, RTTY and DATA RX IF selection

**The switch arm compares the full command. The builder limits the row.**
A change from cached 0 to command 256 is a miss, as is 17 against cached
16. Both builds write 16. With 999 in both places, the arm skips the
build. A different shift alone does not cause a rebuild in these windows.

The [stock probe](#executing-the-command-table-initializer) starts DSP
`02-05` at three supplied targets **inside** `dsp_rx_if_filter_run`
(`cpu` for the windows only). The mode pairs come from the switch table
at `0x1181ebe4` (`stock-binary`). The probe does not execute dispatcher
entry, the mode-change decision or the switch lookup.

| Supplied arm | Modes | Command halfword | Read first with `B0 = 0` |
| --- | --- | --- | --- |
| CW `0x118038ac` | 2, 7 | `0x34` at `0x11832074` | Command |
| RTTY `0x11803880` | 3, 8 | `0x35` at `0x11832076` | Cache |
| DATA `0x1180384c` | 4, 9 | `0x36` at `0x11832078` | Cache |

The probe sets three distinct command words and supplies `A5 = 0x1183206e`,
the state address in `B10`, a comparison slot in `B3` and a gate in `B0`.
With the gate set to 1, the arms skip both reads. With zero and a miss,
the arm rereads its command and calls `0x118028a0` with the state in `A4`
and the unsigned word in `B4` (link `0x118038d4`). The builder writes
`min(B4, 16)` to `0x11835e04` and to `+2 + 2 × active mode`, using the
halfword at state `+0`. Supplying the other slot of the pair in `B3`
separates the comparison slot from the one written.

| Row | Sections per bank | First bank `+36`: numerator / denominator | Second bank `+1024`: numerator / denominator |
| --- | ---: | --- | --- |
| 0–9 | 24 | `0x1182d320` / `0x1182d388` | `0x1182d4e0` / `0x1182d548` |
| 10–16 | 12 | `0x1182d448` / `0x1182d480` | `0x1182d608` / `0x1182d640` |

Rows 10–16 reuse the [SSB numerator and denominator pairs](#executing-the-ssb-builder-and-rx-if-stage-loader).
The builder sets both counts and pointers without reading denominator
coefficients. Unlike the SSB builder, it expands the numerators **inline**,
not through the stage loader. Each bank compares the numerator pointer
at `+4` with the saved one at `+8`. A match leaves even stale triples intact.
On a miss it saves the pointer and copies three words to bank `+16`. Each
later triple is one, the next source word, one.

The selected center (`0x1182d140`) and high value (`0x1182d188`) go to
state `+24` and `+1012`, with their steps at `+28` and `+1016`. Two reads
of the updated cache index the reference (`0x1182d1d0`) and offset
(`0x1182d2c8`). Those table addresses go to `0x11835df4` and `0x11835df8`.
The reference goes to `+2000` and `+2004` unchanged. Only the step at
`+2008` uses `reference − offset + 10 × signed shift`. The builder copies
the raw `0x41` halfword to `0x11835dfc` and stores the scaled value at
`0x11835e00`. For the tested inputs all three steps match
`f(f(x × f(1/96000)) × f(2π))`, where `f` rounds to binary32.

Even on two pointer hits the builder clears 384 bytes at each of `+628`,
`+1616` and fixed `0x1182e370`, clears words `+32`, `+2012` and `+1020`
and sets ready (`0x11835e06`) to 1. The [Python oracle](../tools/dsp_rx_if_cw_data_model.py)
checks ordered accesses, call arguments, links and guarded RAM across
**364 windows: 304 linked builds, 48 cache hits and 12 bypasses**.
Two seeds place state at `0x1182db8c` or 4096 bytes higher. Width inputs
cover 0–17, 256, 999, 32767, 32768 and 65535. Sixteen windows supply
distinct center and reference values and a nonzero offset at rows 9 and 10,
covering all four pointer hit combinations and signed shift extremes. The [TypeScript model](../tools/dsp/rx-if-cw-data.ts)
checks final effects on [synthetic RAM](../tests/dsp/rx-if-cw-data.test.ts) separately.

Each window stops at `0x118032d8` (link `0x118039d8`, supplied
`A10 = 0x11830000` passed in `A4`). The sample entry is a temporary
return substitute for compilation only. The probe never issues it.
These checks do not run the sample cascade or a continuous mode transition,
or establish timing, menu behavior or physical bandwidth.

### Executing the RX IF sample cascade

**Two section banks sit between three cosine mixes.** The [packet probe](../tests/ghidra/C674xProbe.java)
enters DSP `02-05` at `0x11802fa8` with state in `A4`, 32 binary32 inputs
at `B4` and the destination in `A6` (`cpu`). Even with both section counts
zero, all three mixes run. Offsets below are bytes from `A4`.

| Operation in order | State | Return link | Sample destination |
| --- | --- | --- | --- |
| First cosine mix | Step `+28`, phase `+32` | `0x11802fd4` | First stack buffer, entry SP − 312 |
| First bank | Descriptor `+36`, histories `+628` | `0x1180304e` | Alternate with the second buffer, entry SP − 184 |
| Middle cosine mix | Step `+1016`, phase `+1020` | `0x118030d8` | Current buffer, in place |
| Second bank | Descriptor `+1024`, histories `+1616` | `0x11803178` | Continue alternating from the current buffer |
| Last cosine mix and scale | Step `+2008`, phase `+2012` | `0x118032a0` | Supplied `A6` buffer |

Each bank reads its own halfword count. Section `j` (zero-based) takes
an [expanded numerator triple](#executing-the-ssb-builder-and-rx-if-stage-loader)
at descriptor `+16 + 12j`, a denominator pair at the pointer from descriptor
`+12` plus `8j`, and a history pair at the bank's history base plus `8j`.
The source pointers at descriptor `+4` and `+8` are not read. Each
[biquad](#executing-the-four-sample-tx-passband-cascade) (`0x11811aa8`)
processes all 32 samples. Its second history store finishes after the
return to the bank loop. With 24 sections, each bank updates **192 of the
384 history bytes** cleared by the builders.

The [oscillator](#executing-the-shared-nco-steps-and-fast-trigonometry)
(`0x118148b0`) advances the phase before fast cosine (`0x11815dc0`).
Each mix rounds the sample times the cosine to binary32. The last mix
then multiplies that rounded product by `f32(7.07945776)` and rounds
again. With zero steps, zero phases and no sections, a unit input gives
that scale, not one. Moving the scale before the cosine changes low bits
on the nonzero-step controls.

The [TypeScript checker](../tools/dsp/rx-if-cascade.ts) compares every
linked call, ordered access and guarded result for **22 blocks, 350
sections and 2,112 oscillator steps**. The [controls](../tests/dsp/rx-if-cascade.test.ts)
supply count pairs `0/0`, `1/0`, `0/1`, `1/2`, `2/1`, `7/7`, `12/12`,
`15/15` and `24/24`. One series uses `A4 = 0x1182db8c`, zero histories
and separate buffers. The other moves state 4096 bytes higher, swaps the
denominator table addresses and uses distinct nonzero histories, unequal
phases and `B4 = A6`. In each series `1/2` and `24/24` get a second,
silent input block without resetting state. Both produce nonzero output.

The stock save and biquads run in the cascade schedule. The nested
oscillator and fast cosine run on the same registers and RAM before a
return bridge resumes the loop. The stock restore runs separately. The
probe supplies coefficients and state, not helper results. It does not
run the dispatcher or `dsp_rx_if_filter_apply`, determine a menu setting
or physical passband, or test continuous timing or radio hardware.

### Executing RX IF sample application

**The ready word gates the active cascade, not the two fixed passes.**
The [stock packet probe](../tests/ghidra/C674xProbe.java) calls DSP `02-05`
`dsp_rx_if_filter_apply` (`0x118032d8`) with an in-place block of 32
binary32 samples in `A4` (`cpu`; decoded SHA-256 pinned in the
[stock profile](../data/stock-2022-12.toml)). Each fixed pass runs nine
linked biquad sections. The two passes share numerator and denominator
addresses (`0x11830f68` and `0x11830fd8`) but use separate nine-pair
histories at `0x11831020` and `0x11831068`. Each pass alternates two
stack buffers and writes its ninth result back to the caller's block.

After that first pass the routine compares the full `0x41` shift halfword
with the cache at `0x11835dfc`. On a mismatch it rereads the command,
scales its signed value by ten, and reads the reference and offset from
the supplied pointers at `0x11835df4` and `0x11835df8`. Both lookups use
the width cached for the active mode at `0x1182db8c`. It copies the
reference to state `+2004` then `+2000`, updates the shift cache, and
writes a new step at `+2008`. With `f` denoting binary32 rounding, the
checked controls match `f(f(f(f(reference − offset) + scaled shift) ×
f(1/96000)) × f(2π))`. Refresh does not itself reset phases or histories.
It runs even when ready is zero; a cache hit skips the table reads.

Only after the shift check does the routine read `0x11835e06`. With any
of the tested nonzero values (`1`, `0x0100`, `0xffff`) it calls the
[stock cascade](#executing-the-rx-if-sample-cascade) with state
`0x1182db8c` in `A4`, and the same sample pointer in `B4` and `A6`
(link `0x118035a8`). The cascade consumes the supplied expanded
sections and phase state, including the just-refreshed step on a miss.
It returns to the second fixed pass; with ready zero that pass instead
consumes the first pass's output directly. Neither path changes ready.

The [TypeScript checker](../tools/dsp/rx-if-apply.ts) checks **10 blocks,
4 shift refreshes, 6 linked cascades and 81 active-bank sections** in the
`rx` shard. It compares the fixed and active section arguments and all
32 inputs at each entry, the ordered shift-window accesses, the 576
linked oscillator traces, and the final samples, phase, histories,
cache and guard bytes. The [controls](../tests/dsp/rx-if-apply.test.ts)
include binary32 output checks, both signed shift extremes with ready
zero, a high-byte-only shift change, repeated commands and silent blocks
without resetting history. The code, ABI save/restore, biquads,
oscillators and fast cosine run on the stock instructions; the probe
supplies all sample, coefficient and reference/offset data, not helper
results. This does not execute the dispatcher, selectors or the separate
[AM/FM application](#executing-amfm-rx-if-sample-application), and
establishes no physical bandwidth, continuous timing or on-radio behavior.

### Executing AM/FM RX IF sample application

The [stock packet probe](../tests/ghidra/C674xProbe.java) calls DSP `02-05`
`dsp_rx_if_filter_am_fm_apply` (`0x118036e4`) directly (`cpu`; decoded
SHA-256 pinned in the [stock profile](../data/stock-2022-12.toml)). It
supplies the section count in `A4`, pointers to prepared numerator,
denominator and history arrays in `B4`, `A6` and `B6`, and the input and
output block pointers in `A8` and `B8`. One block is 32 binary32 words.

The routine copies the input into the first of two stack work blocks.
Each linked `dsp_biquad_iir_section` (`0x11811aa8`) alternates the work
blocks, advances the numerator pointer by 12 bytes and each denominator
and history pointer by eight, and updates that section's history in
place. Denominator words are `a1, a2`; history words are `s0, s1`, the
addends for the first two samples in the shared biquad recurrence. The
final byte copy takes the current work block, including the original
input when the section count is zero. The zero-section control preserves
raw payloads, including a NaN, without arithmetic.

The [TypeScript checker](../tools/dsp/rx-if-am-fm-apply.ts) in the `rx`
shard compares **10 blocks and 85 ordered section calls**, including one
copy-only block and five in-place blocks. The supplied counts are `0`,
`1`, `2`, `7`, `9`, `15` and `24`. Checks cover linked call arguments and
sample words, final output and history, preserved coefficients and guards,
and ABI restoration. Silent follow-up blocks keep the preceding block's
history. The stock ABI helpers, biquads and final byte-copy data path run;
the input [float-block copy](#executing-the-memory-helpers) runs
with its return delayed by two idle cycles, so only its data path is
covered. This window neither runs the dispatcher or width selectors nor
checks which controls they would supply. It establishes no menu behavior,
physical passband, continuous timing or on-radio behavior.

### Executing IF noise blanker setup and updates

**Changing the configuration can replace the level factor even when the
level cache still matches.** The [stock probe](#executing-the-command-table-initializer)
runs three DSP `02-05` routines separately through return (`cpu`). It sets
[command slots](#executing-the-uart0-command-parser) `0x71` and `0x72`
directly. State offsets below are from `0x118303d8`.

- **History reset (`0x11808ba0`)** has no data loads. It clears all 544
  bytes at `0x11831de8` with 68 doubleword stores, interleaving two
  256-byte spans before the last 32 bytes. The only other stores clear
  the five words at `0x11835e0c` through `0x11835e1c`. The final
  doubleword ends immediately before the command parser at `0x11832008`.
  Neither of the other routines touches this history or those words.
- **Initialization (`0x11808a34`)** sets configuration `+0` to zero,
  depth `+4` to 1 and level `+6` to 5. It uses width entry 1 but **does
  not store the width index** at `+2`. At `+12` it first copies level
  table entry 5, then overwrites it with binary32 **1.1**. A subsequent
  update with `(0, 5)` reads four halfwords and makes no stores.

Initialization writes **2,844 of 2,864 bytes** in the state block. It skips
halfwords at `0x118303da`, `0x118303e2`, `0x11830b6e`, `0x11830b72` and
`0x11830d36`, four bytes at `0x11830d3c` and six at `0x11830f02`. It also
clears `0x11830f28..0x11830f67`, **not** the first eight bytes of the mapped
biquad history or the preceding coefficients. A nonzero configuration
miss repeats the working-buffer clears and sets `+2`, leaving the other
holes intact. Reinitialization preserves that index.

**Update (`0x11808308`)** compares each full command word with its own
cache, configuration first. On a miss it reads the slot again.

| Slot | Observed action on a miss |
| --- | --- |
| `0x71` at `0x118320ee` | Cache all 16 bits at `+0`. Zero skips the rebuild. For nonzero inputs, bits 5:4 select a word at `0x1181eb28` and halfwords at `0x1181eb48` and `0x1181eb50`; bits 1:0 independently select a word at `0x1181eb38`. Store the indices at `+2` and `+4` and set `+12` to **1.1** without changing `+6`. |
| `0x72` at `0x118320f0` | Store the low nibble at `+6`. For 11–15 store **10** there next. Copy the resulting indexed word from `0x1181ead8` to `+12`, even with configuration zero. |

The two selectors cover all 16 pairs. `0x0012`, `0x1012` and `0x10de`
select the same entries but each change rebuilds the buffers. Repeated
`0x7fff` hits; `0x8000` and `0xffff` miss again despite identical cached
bits. An injected level cache of `0x8005` also misses against `0x8005`.
The [MAIN command format](main-dsp-protocol.md) matters: repeated level
`0x1005` misses against cached **5** and restores entry 5, whereas **5**
alone leaves the configuration default in place after a rebuild.

The [model](../tools/dsp_nb_model.py) compares access order, widths and
values plus guarded RAM for two register and memory seeds, including dirty
buffers, repeated calls and independent changes to each slot. Calls carry
RAM but start with fresh registers and a drained pipeline. Two idle
advances allow pending stores to retire: the last history doubleword and
`0x11835e14` clear on the second advance. These are executor observations,
not bus timing. These isolated setup checks do not process samples.

### Executing IF noise blanker samples

**Bypass leaves the input alone. Enabled blocks replace it with delayed,
filtered samples even when nothing triggers.** The [stock probe](#executing-the-command-table-initializer)
starts at `dsp_nb_run` (`0x11808860`) with 32 supplied floats at `0x118264a0`.
All 22 calls run the [command update](#executing-if-noise-blanker-setup-and-updates)
first. Both zero configurations bypass without reading or writing a sample.
The other 20 calls, including configuration **1** without bit 12, take this
path in one DSP `02-05` packet schedule (`cpu`):

1. The [biquad](#executing-the-four-sample-tx-passband-cascade) at `0x11811aa8`
   reads the supplied block, the `.cinit` triple and pair at `0x11830f08`
   and `0x11830f18`, and saved state at **`0x11830f28`**, not `0x11830f20`.
   It writes 32 floats to the stack at `0x11835c90`. Its second history
   word retires after the caller resumes at `0x118088aa`.
2. `dsp_nb_process` (`0x11808500`) reads the stack copy and writes the
   original block. Its third argument is `0x118303d8`. Neither the separate
   history at `0x11831de8` nor the five near-data words cleared by history
   reset are used here.

**Two power comparisons.** Let `x` be the filtered sample, `q` its binary32
square and `f` rounding to binary32. Each sample enters a 480-float ring at
`0x118303ec`. The reference calculation and the output decision use
*different* versions of short power (`0x11830d3c`):

- Only `q < 2.5 × previous power` qualifies for accumulation. The product
  stays double precision: binary32 `0.4` admits `q = 1`. With `x = 1.25`,
  previous power `0.625` and its lower neighbor fail; the upper neighbor
  qualifies. At count **480** that qualifying sample publishes the old sum
  divided by 480, then clears sum and count. A seeded sum of 15 gives
  `1/32` without adding this square. The new reference is used immediately.
- The loop replaces one square at `0x11830b7c` and sums the active slots
  from slot zero with binary32 rounding after each addition. It scales the
  sum, then tests **new power > `f(f(reference × factor) × factor)`**.
  With level 7 and a first filtered sample of 1, three adjacent reference
  values give thresholds one binary32 step below, equal to and one step
  above the new power. Only the first triggers. Squaring the factor first
  would also trigger at equality.

The previous power is one of the [setup holes](#executing-if-noise-blanker-setup-and-updates).
A quiet block with zero previous power leaves the count at zero. After
an impulse, a bypass and a nonzero configuration miss, the first quiet
sample still sees positive power. It advances the reset count to one
before overwriting that power with zero.

**Output and hold.** The delay at `0x11830d44` returns the old sample
before storing `x`. An impulse at index 6 first appears on that route at
index 16 or 30 for widths 6 or 16 (delays **10** or **24**). Width 48
uses length **110**: a seeded cursor reads slot 109 then wraps to zero.
The probe does not wait 110 samples for the impulse to emerge.

For width 6 and reference `1/32`, the same impulse gives no triggers at
level 5 but seven consecutive triggers at level 10. Each reloads the hold
at `0x11830f00` with the width, counting the current sample, for **12**
held outputs. Depth indices 1 and 2 scale the delayed value by their
respective table factors in mode 0. Depth index **0** skips the mode read
and instead replays the 480-sample ring, starting four widths behind the
current write on each trigger. Mode **5** with depth 1 also replays;
`0x0105` does not. A later impulse at index 24 leaves four held outputs
for the next block, which reads the newly supplied mode 0 instead of 5.

**Checks and limits.** The [stock RX catalog](../data/dsp-reports.toml) requires
an exact 425,474-byte `nb-samples` report and 37 stock records, with no synthetic
records. The [TypeScript checker](../tools/dsp/nb-samples.ts) pins the combined
SHA-256 of the two `.cinit` records and selected control entries (68 bytes
without padding). Before the Python oracle was retired, both models agreed
on the same stock report in RX CI, including the prefix independently derived
from the verified image. A separate [offline fixture](../tests/dsp/nb-samples.test.ts)
uses a two-tap filter with no feedback and cannot satisfy the stock catalog.
Only the stock filter leaves positive power at the end of the scheduled quiet
block following the impulse.

The checker compares all 22 runner records byte for byte, including calls,
returns, ordered accesses and guarded memory. To limit the report size, the
probe replaces each of 15 separate preparatory updates with its own SHA-256
over the entire access and guard record. The checker regenerates those digests
in order. A mismatch identifies the update but not the individual access.
Calls start with fresh registers and a drained pipeline. Selected runs carry
RAM; others seed histories or counters. No UART delivery, continuous INT5
path, physical timing or on-radio effect was tested.

### Executing RX Contour reset and control

**Changing the Contour code to zero closes the gate and skips coefficient
setup, even when level and width change too.** Once zero is cached, a
level-only or width-only change reaches `dsp_contour_coeff_calc`
(`0x11811c00`) even with the gate closed. The DSP `02-05` [stock probe](#executing-the-command-table-initializer)
checks the callers (`cpu`), not that calculation. A separate report checks a
[direct coefficient call](#executing-rx-contour-coefficient-calculation) with prepared inputs.

`dsp_contour_init` (`0x11811e6c`) calls `dsp_contour_update` (`0x11811d60`)
**before** clearing history. It does not invalidate the cache. On a hit,
it clears just two doublewords at offsets `+32` then `+24` in the 72-byte
state at `0x118332b8`. Even if update already cleared both, init repeats
both stores. The probe runs update on the same state in a separate schedule
and bridges its return to `0x11811e70`.

`dsp_contour_run` (`0x11811e8c`) checks the three halfwords itself. Both
paths compare level, width and then code, rereading a command on a miss.
For level and width, update reads the command first and the runner reads
the cache first. These are the writes before any coefficient call:

| Slot | Cache offset | On a miss |
| --- | --- | --- |
| `0x4b` at `0x118320a2` | `+2` | Store the signed level as binary32 at `+12`. |
| `0x4c` at `0x118320a4` | `+4` | Store the unsigned width as binary32 at `+16`, substituting 0.5 for zero. Repeating update with `0x8000` or `0xffff` still misses; `0x7fff` hits. |
| `0x4a` at `0x118320a0` | `+0` | Compare and cache only the low 12 bits. A nonzero new code stores ten times that code as binary32 at `+8` and sets the halfword gate at `+22` to 1. A change to zero leaves `+8` alone. |

For example, `0x8007` hits a cached 7, while `0x1000` changes it to zero.
On a change to a nonzero code, only a previously closed gate triggers a
history clear. Update clears `+32` then `+24`, the runner `+24` then `+32`.
The runner uses the final gate read to decide whether to process the
block. A hit for code 7 with gate zero returns without touching the block.
Code zero with gate `0x8000` reaches the same in-place 48-word biquad as
an enabled hit: the block is both input and output, with pointers to `+40`,
`+60` and `+24`.

The `rx` shard requires the [restricted TypeScript checker](../tools/dsp/rx-contour.ts)
to validate the 52,138-byte `rx-contour` report from one bounded read. It
checks 12 resets, 64 direct updates and 32 runner windows across two register
seeds, comparing ordered accesses, links and guarded state, commands, stack
and sample blocks. Offline tests check the TypeScript-generated fixtures
against the [Python model](../tools/dsp_rx_contour_model.py).
All 46 coefficient calls get a return with no side effects;
no coefficients are supplied. Twelve runner windows return and 20 stop
at `0x11811aa8` before the section executes.
These isolated entries do not extend the [startup](#executing-the-startup-interrupt-window)
or [AF playback](#where-playback-replaces-af-samples) windows or establish
menu ranges, physical frequencies, timing, continuous audio or hardware behavior.

### Executing RX Contour coefficient calculation

The DSP `02-05` [stock image](../data/stock-2022-12.toml) has two direct
callers of `dsp_contour_coeff_calc` (`0x11811c00`): `dsp_contour_update`
and `dsp_contour_run`. Init reaches it through update. The separate
`rx-contour-coeff` report calls the coefficient entry itself; it does not
change the reset/control report's supplied coefficient returns.

The gain lookup adds 40 to the signed halfword at `+2`, takes the signed
low halfword of that sum, then clamps it to `[0, 80]`. The selected word
from the shared EQ/Contour table (`0x118327d0`) replaces the level float at
`+12`. The routine uses the frequency float at `+8` and width float at
`+16`, not the command slots. Its first division takes the frequency scaled
by binary32 `2π` and `1/12000`, over `2 × width × min(gain, 1)`. Its second
uses `(1 − q) / (1 + q)`, where `q` is the first result. With the supplied
cosine it stores four doublewords, in order at `+56`, `+48`, `+40`, and
`+64`. These include three numerator words at `+40`, two feedback words at
`+60`, and their neighboring words. Neither gate nor history is modified.

The [TypeScript checker](../tools/dsp/rx-contour-coeff.ts) authenticates the
gain-table fingerprint before checking all 16 stock records byte for byte.
Eight prepared states under two register/stack seeds cover both clamps,
signed-halfword wrap, gains below, at and above unity, zero and nonzero
frequency, and width `0.5` as already prepared by the caller. Both stock
`c6xabi_divf` calls execute on the live state at each boundary. The probe
checks the `c6xabi_cosf` argument and link but supplies `0.5` or `−0.25` in
place of executing that helper. It checks the ordered accesses, coefficient
stores, return, preserved registers, and guarded state, command slots, and
stack. The report does not execute the callers, UART delivery, or the
48-word biquad; it does not establish physical response, timing or on-radio
behavior.

### Executing CW APF reset and control

The CW Audio Peak Filter has **two command caches**. Initialization
(`0x118061a4`) calls `dsp_apf_update` (`0x11805c60`). The block runner
(`0x1180692c`) calls `dsp_apf_process` (`0x11806570`) instead. Process
checks the first cache itself. When it returns, the runner checks a
second cache. Both use the same halfword at `0x118320de` (opcode `0x69`),
not the [CW WIDTH selector](studies/cw-width.md).

**Reset.** Init clears the gate at `0x1182b0a0 + 108` and sets the cached
word at `+0` to `0xffff` before calling update. This forces a refresh even
on a second init with command 1, but `0xffff` itself is a hit. Init does
**not** clear all 112 control bytes. After update, stock `dsp_memset`
clears all 2,848 bytes starting at `0x1182c4bc`. Seven `dsp_fir_init`
calls clear delay lines again and write four-word descriptors: delay
pointer, coefficient pointer, tap count and index zero.

| Call order | Descriptor offsets from `0x1182c4bc` | Delay offsets | APF table numbers | Taps per call |
| --- | --- | --- | --- | ---: |
| 1, 2 | 40, 1252 | 88, 1300 | 1, 0 | 291 |
| 3, 4 | 56, 1268 | 88, 1300 | 3, 2 | 189 |
| 5, 6 | 72, 1284 | 88, 1300 | 5, 4 | 101 |
| 7 | 2464 | 2480 | 6 | 91 |

The first six descriptors share just two lines. Init finishes by clearing
the halfwords at offsets 2844 and 2846. The seven [table addresses](../data/map/DSP-02-05/ram-cinit.tsv)
are passed as pointers. No table contents are supplied or read during setup.
The [isolated FIR step](#executing-the-shared-fir-steps) uses table 6 separately.

**First cache.** Update reads the command before the cache; process reads
the cache first. On a miss both reread the command and store it at `+0`.
For 1, 2 and `0x0fff` they write ten times the word as a float at `+4`,
clear `+110`, refresh coefficient fields and clear bytes 44–107 before
setting the gate to 1. For zero and the tested misses at or above `0x1000`
they overwrite the cache with zero **without** clearing the old gate.
Thus `0x1000` misses again. A zero cache bypasses the section even with
a stale gate. On a hit for 1, supplying gate 0 bypasses it while 2 reaches
the same 48-sample biquad boundary as a refresh (`0x11811aa8`).

**Second cache.** On the process bypass, the runner compares the word at
`0x1182c4bc` with `0x69`'s value. For `0x1000`, `0x1001`, `0x2fff` and
`0x3001` it saves the high nibble at `+2846` and ten times the low 12 bits
at `+4` as a float. The runner probe stops at the first [software division](#executing-software-division)
(`0x11810660`), with inputs 3000 minus that float and 12000. `0x4001`
and `0xffff` instead leave a zero cache and zero at `+2844` and return.
The later call from the runner into the [sample step](#executing-one-cw-apf-sample)
remains static evidence.

The DSP `02-05` [probe](../tests/ghidra/C674xProbe.java) and [independent model](../tools/dsp_apf_model.py)
check 64 windows across two register seeds (`cpu`), including ordered
accesses, call links, operands and guarded state. Only completed windows
carry RAM forward. Separate schedules run update, process, the register
restore and 72 stock [divisions](#executing-four-sample-tx-compression)
on the same executor state. In these 64 windows only `tanf` gets a supplied
result: 1/8 for word 1 and 1/16 for the other refreshes, after checking its
argument against π × (10 × word) / 12000 for those inputs. The separate
update trials below use the stock tangent instead.

### Executing CW APF update with linked tangent

**A cache miss can refresh the coefficients without a supplied math result.**
The DSP `02-05` `cpu` check starts at `dsp_apf_update` (`0x11805c60`), not
at init, process or the block runner. It carries the guarded 112-byte
control block at `0x1182b0a0` across 24 calls per seed. Registers and stack
start fresh on each call. Across the two seeds:

- Six hits (repeated 1, `0x0fff` and a final zero per seed) leave the block
  unchanged. Twelve misses for zero, `0x1000`, `0x8001` or `0xffff` store
  the command and then zero at `+0`, without clearing an old gate or
  touching the coefficients. Both consecutive `0x1000` calls miss.
- Thirty misses refresh the block. The synthetic words are 1 (twice per
  seed), 2, 11, 12, 299–301, 899–901, 1199–1201 and `0x0fff`. Update stores
  `w = 10 × word` at `+4`, clears the halfword at `+110` and calls
  [RTS tangent](#executing-rts-tangent) (`0x11813fe0`). The result `t`
  returns to `0x11805ce8` in A4 and is stored at `+8`.

**Rounding matters before the call.** Write `f` for binary32 rounding.
The checked A4 argument is `f(f(w × f(π)) × f(1/12000))`. Relative to
rounding `w × π / 12000` just once, word 12 gives one float step below
and 301 one above. The tangent folds are 0, 1, 2 and 7. Both paths through
its [software divider](#executing-software-division) run.

**Four further calls use a different divider.** The following grouping
matches the operands of `0x11816fe0` on these inputs. Round every operation
to binary32. Let `s = t × t`, `g = t × f(1000/30)` and `h = t × f(1/30)`.
The common denominator is `(1 + h) + s`.

| Result | Numerator | Control offset and stored value |
| --- | --- | --- |
| A | `(1 + g) + s` | `+12`: A × `f(0.001)` |
| B | `2 × (s − 1)` | `+16`: B × `f(0.001)` and `+32`: B |
| C | `1 − (s + g)` | `+20`: C × `f(0.001)` |
| D | `(1 − h) + s` | `+36`: D |

The C numerator changes sign between 11 and 12. The [refined reciprocal](#executing-four-sample-tx-compression)
matters: 58 of the 120 quotients differ from a once-rounded exact ratio.
Update stores D first, then the pair `(1, B)` at `+28`, scaled C and the
scaled A/B pair. Each pair appears as eight byte stores. It clears bytes
44–107 before writing 1 to the gate at `+108`.

**Execution boundary.** The [RX probe](../tests/ghidra/C674xProbe.java)
uses return shims at the tangent and coefficient-divider calls in the
update schedule. It runs each stock helper separately on the same registers
and RAM before continuing the caller. The register restore also runs
separately. Tangent resumes at checked links, with two modeled idle
advances at software-divider store splits. The [Python oracle](../tools/dsp_apf_model.py)
and [standalone Node check](../tools/dsp/apf-linked.ts) compare ordered
accesses, arguments, results and guarded state. Stock runs load the checked
`.cinit` inputs;
[offline tests](../tests/dsp/apf-linked.test.ts) use synthetic tables.
These are isolated updates, not evidence of physical frequencies, menu
ranges, filter response, continuous scheduling, timing or radio behavior.
The [sample step](#executing-one-cw-apf-sample) is a separate experiment.

### Executing one CW APF sample

**`0x118062d4` processes one sample, not a set of coefficients.** In the
DSP `02-05` `cpu` checks, `dsp_apf_sample_step` takes a binary32 input in
A4 and returns a binary32 result in A4. It advances three phases, calls
`dsp_apf_sine` (`0x11813dc0`) on each new phase and then runs one or three
[full FIR steps](#executing-the-shared-fir-steps). No width, pitch or
command read appears in these calls.

**Phase and sine.** Relative to `0x1182c4bc`, the phase/step pairs are
`+16/+20`, `+24/+28` and `+32/+36`. Each phase gets the rounded sum before
its sine call. For sums above `T = f32(2π)` there is a second store after
repeated binary32 subtractions of T. A sum of 21 takes three subtractions.
T stays T, and −0.75 stays negative. Changing just one step changes only
that call's angle. The three return links are `0x11806354`, `0x118063c8`
and `0x11806430` in order.

The former cosine label fails at zero: **A4 returns +0, not 1**. Opposite
half-radian inputs give opposite signs, and ±`f32(π/2)` give ±1. Through
that quarter turn the signed input reaches the polynomial unchanged. On
larger tested magnitudes through T, the helper calls [truncation](#executing-rts-rounding-and-truncation)
on the magnitude, then reduces by multiples of split π and applies sign
and fold parity. It reads all four weights at `0x118333f0` and evaluates
the odd correction in powers of the squared residue, rounding each product
and sum. The [fast NCO routines](#executing-the-shared-nco-steps-and-fast-trigonometry)
use the same weights but group the products differently: at 1.5 radians
the APF result is one binary32 step below fast sine.

**Sample path.** The halfword at `+2846` selects one row below. At each
stage, multiply by the corresponding sine, then run the indicated FIR and
double its return. A dash skips the FIR and doubling, not the multiplication.
The step rereads the selector after the first FIR when present and after
the last FIR before applying the final factor. Each operation rounds to
binary32.

| Halfword at +2846 | First descriptor | Second descriptor | Last descriptor | Final factor |
| --- | ---: | ---: | ---: | ---: |
| 1 | +1252 | +40 | +2464 | 1.7782794 |
| 2 | +1268 | +56 | +2464 | 1.5848932 |
| 3 | +1284 | +72 | +2464 | 1.4125376 |
| 0, 4, `0x0101` | — | — | +2464 | 1 |

The [probe](../tests/ghidra/C674xProbe.java) checks 34 isolated steps,
102 linked and 32 direct sine calls and 90 FIR calls under two register
seeds. It supplies asymmetric three-tap filters at the [reset descriptor locations](#executing-cw-apf-reset-and-control),
not the seven operating tables. Three consecutive calls for each of 1–3
carry the delay lines and indices across wrap. Each FIR executes the real
signed remainder, including 3 modulo 3 returning zero. The packet compiler
cannot nest `CALLP`, so the probe runs separate helper schedules on the
same registers and RAM before issuing each continuation. No arithmetic
result is supplied.

The [Python stock check](../tools/dsp_apf_sample_model.py) uses the private
`.cinit` weights. A [standalone TypeScript checker](../tools/dsp/apf-sample.ts)
uses the existing NCO model weights. Both compare ordered accesses, links,
arguments, results and guarded memory. These checks do not run the caller
into this step, establish continuous timing or measure a radio's filter response.

### Executing software division

`c6xabi_divf_soft` (`0x11810660`) takes the numerator in A4 and the
divisor in B4, and returns the result in A4. The DSP `02-05`
[stock probe](../tests/ghidra/C674xProbe.java) starts at the divider,
not in the APF runner. With 12000 as divisor, the three distinct
[second-cache inputs](#executing-cw-apf-reset-and-control) give these
binary32 results (`cpu`):

| Low 12 bits | Numerator | A4 on return |
| ---: | ---: | --- |
| 0 | 3000 | `0x3e800000` |
| 1 | 2990 | `0x3e7f258c` |
| 4095 | −37950 | `0xc04a6666` |

**The first helper tests for NaN, not zero.** In 36 direct calls,
`0x118170c0` returns 1 for both signs of the quiet and signaling NaNs
and 0 for both signs of zero, subnormals, normals and infinity. The
map now names it `c6xabi_is_nan_f`. The divider checks the numerator
first. A NaN there skips the second check. In the tested NaN cases it
returns the original numerator, even for 1 divided by a signaling NaN.

**The other helper takes an unsigned high product.** `0x11816b80` returns
the upper 32 bits of A4 × B4 in A4, including the carries from the low
halves. The [model](../tools/dsp_soft_division_model.py) checks 20 direct
products and every intermediate product in the divider. On the normal
input pairs the divider reads one byte of the eight-byte `.cinit` record
at `0x11833440`, indexed by the top three fraction bits of the divisor.
The probe copies just this checked record. Five pairs of products refine
a reciprocal. A further product uses the numerator; 22 of the 52
normal-input calls use one more product near a rounding boundary.

**All eight indices are exercised.** The probe checks the source header
and the model independently selects the record by destination. For seven
indices the initial estimate matches a truncated reciprocal of the lower
edge of the interval. At index 5 the loaded seed is smaller than that
prediction. The one-byte access and first multiply agree with the parsed
record; the reason for the different seed is unknown. The tests use the
actual record, not a fitted correction. They straddle both boundaries
of [1.625, 1.75) with adjacent binary32 divisors and include −3 / 1.6875
inside the interval.

The model rounds the exact integer ratio separately from those products.
For 3 / 7 the software result is `0x3edb6db7`, one float below the
[compression divider](#executing-four-sample-tx-compression) at `0x11816fe0`.
For 1 divided by binary32 2.4 the order reverses: `0x3ed55555` versus
`0x3ed55554`. These are not general IEEE guarantees. Half the smallest
positive normal returns zero; dividing the largest finite positive number
by 0.5 returns `0x7fffffff`. Both 1 / −0 and 1 divided by the negative
largest subnormal return positive infinity.

**Execution boundary.** The 78 divider trials across two register seeds
execute 152 classifier calls and 594 high products. `CALLP` returns to
`0x11810678` and `0x11810984` stay in their schedules. Ordinary B3 returns
split execution at `0x11810690`, `0x11810970`, `0x118109c0` and, when
needed, `0x11810a18`. The next schedule starts at the checked return PC
on the same registers and RAM. Two modeled idle advances at the splits
allow pending stack stores to retire. No arithmetic result is supplied.
Checks cover links, operands, returns, the stack pointer, guards and
ordered memory accesses. This does not establish uninterrupted pipeline
timing, later APF setup, sample processing or hardware behavior.

### Executing RTS unsigned division

The `tx` shard calls `c6xabi_divu` (`0x11816940`) directly on DSP `02-05`
[stock](../data/stock-2022-12.toml) (`cpu`), separately from the
[ePWM time-base calls](#executing-epwm1-time-base-setup). The routine takes
an unsigned 32-bit dividend in A4 and a nonzero divisor in B4, and returns
the truncated quotient in A4. The probe runs 30 ordered operand pairs under
each of two scratch seeds, including a zero dividend, high-bit and maximum
operands, and neighbors of exact quotient boundaries.

The direct calls cover the return delay window and must branch to the
sentinel with B3, B15 and the callee-saved registers intact. The probe observes
no data-access events or memory writes. The [TypeScript checker](../tools/dsp/rts-divu.ts)
checks all 60 records in the 2,160-byte report against exact unsigned integer
division, the ordered inputs and the recorded return and access guards.
This checks only the sampled nonzero divisors, not division by zero or
on-radio timing.

### Executing RTS double-precision scaling

The `tx` shard calls `c6xabi_ldexp_d` (`0x118158c0`) directly on DSP `02-05`
[stock](../data/stock-2022-12.toml) (`cpu`). The routine takes a binary64
operand in A5:A4 and a signed power of two in B4. For the tested normal
inputs and results it changes only the biased exponent and returns the
result in A5:A4. The 14 ordered cases cover both signs, nontrivial
significands, positive, zero and negative scales, and exponent boundaries.
Each case runs under two distinct scratch seeds and stack placements.

The bounded probe includes the return delay window and checks the sentinel
return, B3, B15, the callee-saved registers, and unchanged stack and `errno`
guards. The [TypeScript checker](../tools/dsp/rts-ldexp-d.ts) checks all 28
records in the 2,800-byte report for exact operands, results and return state,
no data-access events and unchanged guards. This does not establish behavior
for zeros, subnormals, infinities, NaNs, overflow, underflow, or on-radio timing.

### Executing the double-precision splitter

On DSP `02-05` [stock](../data/stock-2022-12.toml), `0x11816cc0` is a
`modf`-like splitter on the tested finite normal binary64 inputs, not a
`frexp`-style mantissa/exponent splitter. `dsp_split_double` is a descriptive
map name, not a recovered library symbol. The direct `tx` probe passes the
input in A5:A4 (A4 low) and an aligned eight-byte cell in B4. The routine
stores the integral part (truncated toward zero) in the cell and returns the
fractional part in A5:A4.

The [TypeScript checker](../tools/dsp/rts-modf-d.ts) checks all 50 calls in the
5,650-byte report (`cpu`): 25 ordered cases in each of two scratch frames,
including both signs and cases around one and 2^52. It checks the result
words after the return delay, exactly one eight-byte store with the expected
payload and no other recorded accesses, the cell readback, the sentinel return,
and stack and `errno` guards. With the probe's zeroed floating-point controls,
the tested negative inputs below unit magnitude stored positive integral
zero, and the sampled exact-cancellation and large negative integral cases
returned positive fractional zero. This does not establish a general zero-sign
rule, behavior for zero, subnormal or nonfinite inputs, or other FP modes or
flags.

In the static call path from `c6xabi_math_log_d`, the wrapper at
`0x118173a0` reloads the integral part and discards the fraction. The probe
calls the split routine directly; it does not execute that wrapper or verify
general C6000 ABI, pipeline or on-radio behavior.

Despite its map name, `c6xabi_math_log_d` (`0x11813ba0`) computes the natural
exponential `exp(x)`, and its caller `c6xabi_log10_d` (`0x118171c0`) multiplies
the input by `ln(10)` before calling `c6xabi_math_log_d` to compute
`exp(x × ln(10)) = 10^x` (not `log10(x)`). Both routines, along with
`c6xabi_divd` (`0x1180cfe0`) and `c6xabi_log10f` (`0x118154a0`), are verified
directly on [authenticated DSP `02-05` stock](../data/stock-2022-12.toml) in the
freestanding MIT C99 C674x core ([`tools/check-dsp-routines.ts`](../tools/check-dsp-routines.ts), `cpu`):

- **`c6xabi_divd` (`0x1180cfe0`):** 13 binary64 cases spanning normal values, extreme exponents (`1e-200 / 1e100`, `1e200 / 1e-100`), signed zeros, division by zero, infinities, and `NaN / 1` match IEEE-754 `a / b` bit-for-bit (0 ULP) with `B15` preserved; two additional divisor-NaN cases (`1 / NaN`, `2.5 / NaN`) confirm a stock TI RTS early-exit quirk that returns the ordered dividend `a` unchanged.
- **`c6xabi_math_log_d` (`0x11813ba0`, `exp(x)`):** 11 normal inputs (`-100` to `709`, including `0`, `±0.5`, `±1`, `-2.5`, `±10`) match IEEE-754 `exp(x)` within 1 ULP; positive overflow (`1000`) saturates to `DBL_MAX` (`0x7fefffffffffffff`) and deep negative inputs (`-709`, `-1000`) flush to `+0.0`.
- **`c6xabi_log10_d` (`0x118171c0`, `10^x`):** 11 inputs across `-10` to `+3.5` (including scope-gain dB scaling) match `exp(x × ln(10))` within 1 ULP with `B15` preserved.
- **`c6xabi_log10f` (`0x118154a0`):** 12 positive inputs (`1e-10` to `1e10`, including `1`, `2`, `0.5`, `10`, `100`, `0.1`, `0.001`, `π`, and AGC/meter/scope magnitudes) each run under three incoming `A8`/`A9` scratch poisons (`0x00000000`, `0xdeadbeef`, `0xffffffff`). Under the C99 core's SPRUFE8B §4.2.14 4-phase `MPYDP` operand-read model (where `INTDP`'s E4 low-word commit feeds `MPYDP`'s E2 read while the stale E1 low word enters only the low-order `lo × lo` partial product), all 36 trials return bit-exact `log10f(x)` (0 ULP) with identical `FMCR` flags across all three poisons. This reflects SPRUFE8B phased partial-product modeling (`cpu`), not physical TMS320C6746 silicon measurement (`bench`).

### Executing the binary64 NaN predicate

On DSP `02-05` [stock](../data/stock-2022-12.toml), `0x11817080` tests for
NaN, not zero. `dsp_is_nan_d` is a descriptive map name, not a recovered
library symbol. The direct `tx` probe passes the binary64 bits in A5:A4
(A4 low). The routine stores those bits to the stack and reloads them twice
for a floating-point self-compare. After the return delay, A4 is 1 for NaN
and 0 for ordered inputs; B4 holds the complementary equality bit.

The [TypeScript checker](../tools/dsp/rts-isnan-d.ts) checks all 80 calls in
the 14,320-byte report (`cpu`): 20 inputs crossed with two incoming B5:B4
controls in each of two stack/status frames. Inputs include both signs
of zero, normals, subnormals, infinities, quiet NaNs and signaling NaNs,
including NaNs with a fraction only in the low word. Checks cover the
result and returned words, initial and final modeled FAUCR, all six
branch and delay anchors, the sentinel return with B3 and B15 preserved,
and one eight-byte write followed by two eight-byte reads at entry B15
minus eight. The probe also checks scratch readback and both guards.
This is direct-entry execution evidence only; it does not establish caller
behavior, general ABI guarantees or hardware FP flags.

### Executing RTS tangent

**`0x118141e0` is a shared return tail on the tested paths, not a delay
call.** The DSP `02-05` [packet probe](../tests/ghidra/C674xProbe.java)
starts at `c6xabi_tanf` (`0x11813fe0`) with an angle in A4. All 160 calls
reach `0x118141e0` once with the result already in A4 and the original
link in B3. B15 is still eight bytes below entry. A10 has its incoming
value but A11 still holds the argument. The last two stack loads read the
saved B13:B12 pair and A11. The probe checks the original return PC,
restored stack and preserved registers (`cpu`). The return schedules
cover only `0x118141e0`–`0x118141e7` of the separate static row. The map
names this site `c6xabi_tanf_return_tail`. No trial enters it independently.

**The fold uses a rounded addition.** For the signed input `x`, form
`x × (2/π)`, add a half with the sign of the product and truncate to an
integer `n`. Round the scale constant and each arithmetic operation here
and below to binary32. One float below rounded π/4, the product is one
float below 0.5, but adding 0.5 rounds to 1. Two floats below π/4, the
fold is zero. The negative controls mirror this change.

The linked [truncation and split](#executing-rts-rounding-and-truncation)
operate on **the original signed angle**, not the scaled product.
`c6xabi_modff` stores the whole part and returns the fraction to
`0x118173cc`. `c6xabi_truncf` returns the whole part to `0x1181404c`. With
`H = 1.5703125` and `L = f32(π/2 − H)`, the raw residue is
`((whole − n × H) + fraction) − n × L`. The polynomial argument `r` clips
that residue to ±`f32(π/4)` **without changing the fold**. At rounded
`k × π/4` for `k = 35, 65, 127, 233`, the positive controls overshoot the
lower limit by 4 and 3 float steps or the upper limit by 9 and 2 steps,
respectively. Neither adjacent float clips in those four triples. Both
signs and both seeds together give 16 clipped calls.

**The two division paths.** The probe loads checked `.cinit` records.
Tangent reads `b, c` together at `0x11833408`, then `a` at `0x11833400`.
With `z = r × r`, form `P = r + r × (a × z)` and
`Q = (0.5 + z × (c + b × z)) + 0.5`. Replacing the two half additions
with a single addition of 1 can change Q by a float step.

| Fold | Calls | [Software division](#executing-software-division) A4 / B4 | Return link and result |
| --- | ---: | --- | --- |
| Even | 84 | P / Q | `0x118141cc`, keep the quotient. Both input zeros give +0. |
| Odd | 76 | Q / P | `0x11814184`, negate the quotient. The sign changes across the tested neighbors of π/2 and 3π/2. |

For each nonzero control the divider reads one seed byte from the table
at `0x11833440`. All eight indices occur. Neither zero needs a seed. No
helper result is supplied. The schedules resume at checked
links on the same registers and RAM, with the divider's two idle advances
at store-tail splits. The [Python oracle](../tools/dsp_rts_tangent_model.py)
checks exact operands, integer-ratio rounding, ordered accesses, results,
stack guards and unchanged `errno`. A separate identity check requires
`atan(result)` to differ from `atan(tan(x))` by less than `2⁻¹⁹` radians.
This is not a tolerance on the returned word. The
[standalone Node model](../tools/dsp/rts-tangent.ts) also checks the full
report. Its [offline controls](../tests/dsp/rts-tangent.test.ts) use a
synthetic rational approximation and reciprocal seeds.

These trials cover 40 magnitudes with both signs and two register and
stack seeds. Nonzero controls range from `2⁻¹⁶` to `4096.5` radians.
They are not a sweep or an accuracy guarantee. The check excludes
other inputs, including subnormals, large arguments, infinities and NaNs.
It does not test other floating-point modes, uninterrupted pipeline
timing, callers or hardware.
The [isolated APF update](#executing-cw-apf-update-with-linked-tangent),
[RX Low-Cut](#executing-rx-low-cut) and [RX High-Cut](#executing-rx-high-cut) link this helper.
The [reset and process controls](#executing-cw-apf-reset-and-control)
retain supplied tangent results.

### Executing notch initialization and IF bank selection

The three notch resets leave different starting values. The
[stock probe](../tests/ghidra/C674xProbe.java) follows both calls to the
real clear helper in each routine. It checks the order, width and value
of accesses against an [independent model](../tools/dsp_notch_model.py),
then compares the banks and nearby fields, including guards. Each reset
runs twice on the same state, so a second write of zero is observable.

| Routine | Result after clearing the two banks |
| --- | --- |
| Auto Notch (DNF), `0x11807240` | Two 3,612-byte banks at `0x11822000` and `0x11822e1c`. At offset `0xe14` the first gets another zero and the second gets binary32 **1.0**. Eight doubleword stores clear the next 64 bytes, stopping just before the delay ring at `0x11823c78`. |
| AF manual, `0x1180ca2c` | Two 116-byte banks at `0x11832c78` and `0x11832cec`. The first halfword of each becomes **999**. |
| IF manual, `0x1180b694` | Two 232-byte banks at `0x11832430` and `0x11832518`. The low 12 bits of command word `0x3b` gate update requests. With zero in those bits the initializer writes zero twice at offset 2 of bank 0 and never calls the update. |

The automatic reset clears the adaptation flag, step word and frame
counter, **not** the ring index. Both manual resets clear two crossfade
words and a **halfword** selector (IF `0x11835e34`, AF `0x11835ea0`).
The next two bytes after each selector retain their supplied values.

The IF probes supply three UART register values directly: RX mode
(`0x31`), manual notch (`0x3b`) and signed IF shift (`0x41`). For the
reset only, the probe temporarily makes the update return immediately.
That keeps bank 0 selected during the second comparison.
The incoming word is unsigned but the cached halfword is sign extended:
`0x0002` requests one update, `0x8001` requests two and `0x8000` requests
none. This counts calls **with the substitute**, not with a real update
between comparisons. The 120 reset calls cover two register seeds, with
IF controls varying mode (0 or 9), shift (0 or −17) and seven notch words.

#### What changes when the IF update runs

A separate window starts at `0x1180afc4`, after the register save in
`dsp_manual_notch_update`. It stops before `0x1180b0c0`. The probe
supplies the Q words at `0x11835e40` and `0x11835e44` as floats 1 and 2.
It checks both starting banks, all ten mode codes, three shifts and
ten notch words under two seeds: **1,200 windows**.

- The update selects the **opposite** bank, clears both crossfade words
  and caches the shift, notch word and mode. A nonzero upper nibble
  selects the first Q word; zero selects the second. The bank flag at
  offset 32 is 1 or 0 respectively.
- Offset 4 in that bank receives ten times the low 12 bits as a float,
  **before** the limit. For example, `0x1141` stores 3,210. At the stop,
  A0 holds the value limited to 3,200 and negated for modes 0, 3, 4
  and 7. This includes negative zero. A5 holds ten times the signed shift.

This checks neither the later coefficient calculation nor the filter
response. The Q inputs do not establish the radio’s actual Q settings.

### Executing the automatic notch adaptation reset

In [DSP 02-05](../data/stock-2022-12.toml), the only direct call found to
`dsp_auto_notch_adapt` (`0x11806b74`) is at `0x118074d4` in
`dsp_auto_notch_run` (`0x118072c0`). The runner selects this call when its
frame counter is zero and sets the counter to one after the return.
The bank-scale comparison belongs to a different counter case. This is
static caller evidence: the [RX probe](../tests/ghidra/C674xProbe.java)
enters the leaf directly through its return at `0x11806cca`. The separate
command updater (`0x11806ccc`) and sample filter (`0x11806f20`) are outside
this window, as is the full runner.

The leaf reads no data memory and unconditionally resets both banks. In
bank order (`0x11822000`, then `0x11822e1c`), each gets the following
zeroed spans, in this order:

| Bank offset | Extent | State (filter use identified statically) |
| --- | ---: | --- |
| `+0x40c` | 512 bytes | 128 binary32 adaptive weights |
| `+0x90c` | 896 bytes | Working state, including the sample staging area at `+0xb0c` |
| `+0x00c` | 1,024 bytes | 256-word in-bank sample history ring |

Each bank also gets zero at word `+0` and halfword `+8`. At `+0xe14`,
bank 0 gets zero and bank 1 gets binary32 one. The leakage word at
`0x11835e70` receives `0x3f7ffff8` (`1 − 2⁻²¹`); the one word is formed
by adding **eight to those integer bits**, not by floating-point
arithmetic. There is no sample math or floating-point rounding in this
leaf. It also clears the frame counter, adaptation flag, and 64-byte
header at `0x11823c38`. The work buffer (including `0x1182001c`), separate
2,048-word delay ring, ring index, step word, command and cache, and
untouched bank gaps keep their supplied bits.

The [TypeScript checker](../tools/dsp/rx-auto-notch-adapt.ts) compares
four complete leaf calls: two initial register/RAM seeds with contrasting
command, flag and counter values, each followed by a repeat on the
returned state. It checks the order, widths and values of 4,881 stores
per call as represented in the probe (eight byte accesses per nonaligned
doubleword instruction, eight aligned doublewords for the header), and
compares a digest over the guarded RAM after each call. This is `cpu`
evidence for the adaptation **reset** only, not for weights evolving
under input samples, continuous scheduling, or a physical notch response.

### Executing the automatic notch sample filter

In [DSP 02-05](../data/stock-2022-12.toml), the two static calls in
`dsp_auto_notch_run` (`0x118076f0` and `0x11807704`) supply separate
source, bank and destination addresses to `dsp_auto_notch_filter`
(`0x11806f20`). The [RX probe](../tests/ghidra/C674xProbe.java) enters
that filter directly and follows its disjoint-buffer path through the
return. A4 holds the bank, A6 the destination and **incoming B4 the
source**: the first packet that changes B4 to the bank also copies its
pre-write value to the register that walks the input samples.

1. Stage 96 inputs at bank `+0xb0c` and in the 256-word ring at `+0x00c`.
   The halfword cursor at `+4` advances after each write and wraps to zero
   after 255. The value at the **new** cursor is staged at `+0xc8c` for
   that sample's subtraction. If the unsigned halfword at `+8` is below
   20,000, increment it and store binary32 0.03 at `+0xe0c`; otherwise
   leave the counter unchanged and store 0.003 there.
2. The filter itself updates 128 weights at `+0x40c` on each sample.
   Let `F` mean rounding to binary32 in the tested mode. For history
   word `h` from the sliding window at `+0x90c`, the new weight is
   `F(F(leak × oldWeight) + F(F(previousResidual × rate) × F(0.3 × h)))`.
   `previousResidual` starts at bank `+0`; `leak` is read once from
   `0x11835e70`. Read the new weights back and add each rounded
   `weight × h` to the binary32 estimate, low lane before high lane.
   The new residual is `F(desired − estimate)`; write the 96 estimates
   at `+0x60c`, the 96 residuals at `+0x78c`, and retain the final
   residual at `+0`.
3. Move 128 words from `+0xa8c` back to `+0x90c` for the next block.
   This history move is separate from the cursor ring. Multiply each
   residual by the current gain at `+0xe14` for the destination, and
   advance the gain by the word at `+0xe18`, clamped to [0, 1] for the
   next sample. The first multiply uses the supplied gain, not the
   clamped next value.

The [TypeScript checker](../tools/dsp/rx-auto-notch-filter.ts) compares
both banks in separate calls with finite synthetic samples and state:
one wraps the cursor and crosses into the 20,000 counter boundary,
while the other starts at that boundary and does not wrap. They use
both leakage words and exercise the lower and upper gain limits.
The [`rx` report](../data/dsp-reports.toml) checks 192 samples and
24,576 weight updates. Each block reports the byte length and SHA-256
of the complete ordered access stream (including each byte of a
nonaligned doubleword) and a digest of the guarded bank, source,
destination and nearby leakage state. This is bounded `cpu` evidence
for the disjoint leaf only: the alternate destination branch,
command update (`0x11806ccc`), adaptation helper (`0x11806b74`),
initializer (`0x11807240`), and full runner (`0x118072c0`) do not run
in these trials. There is no interrupt, timing, physical notch response,
or on-radio result.

### Executing the IF manual notch sample path

The sole static caller of `dsp_manual_notch_run` (`0x1180b28c`) in
[DSP 02-05](../data/stock-2022-12.toml) is INT5 at `0x118040d4`.
On the RX branch where the scope-gain call returns zero, it passes the
IF staging write pointer after AGC PWM output and before the IF noise
blanker, RX IF filter and AGC update. The [RX stock report](../data/dsp-reports.toml)
starts at the notch entry instead: it does **not** execute INT5 or its
neighbors. The probe supplies the command words, matching active-bank
cache for enabled trials, bank selector, readiness flags, synthetic
coefficients and input/history samples, and initial crossfade state.
An attempt to enter the coefficient update fails this probe.

- **Bypass:** Raw mode 5 (AM) leaves the samples and banks unchanged.
  Outside AM, zero in the low 12 bits of `0x3b` clears the selected
  bank's cached command halfword at `+2` and bypasses the block, even
  for `0x8000`. A nonzero low field can still leave the samples alone
  when neither bank is ready. Mode 6 (FM) was also exercised at this
  direct IF entry with prepared state; that is not a test of FM routing.
- **Bank application:** The selected bank's cached command gates the
  sample path. A nonzero halfword at bank `+0xe4` marks a ready bank.
  The selected bank runs if ready; the other bank runs if ready and
  the starting gain is below 1, even with a zero command cached in
  that other bank. Each uses six linked `0x11811aa8` calls of 32 floats:
  the bank reuses its three numerator words at `+0x24` and two
  denominator words at `+0x48`, with history pairs at `+0x64`, `+0x6c`,
  `+0x74`, `+0xa4`, `+0xac`, and `+0xb4`. Both branches start from the
  unchanged input. Each filters through stack work buffers, leaving a
  separate result block before the in-place output write.
- **Output:** If only one bank runs, it supplies the result directly.
  When both run, a count below 2,880 copies the previous bank's result
  and adds 32 to the count. At the checked boundary of 2,880 the count stays
  fixed and each sample blends the results using the incoming gain and
  its complement. The binary32 gain advances after each sample while
  it is below 1; the tested near-unity gain can cross 1 without clamping.

The [TypeScript checker](../tools/dsp/rx-manual-notch.ts) compares 11 blocks
and 60 ordered section boundaries, both banks' results and updated
histories, sample and state guards, and the return ABI. Repeated blocks
carry live history into zero input. The packet compiler cannot schedule
`MPY32`: as in the [stream check](#executing-mcasp0-stream-startup), the
probe runs that bank-offset instruction's original SLEIGH arithmetic at
issue and checks its operands and result. This is bounded `cpu` evidence
for the prepared IF path, not for coefficient generation or a radio's
notch response. AF and automatic notch, interrupt execution and timing,
and hardware behavior are outside this check.

### Executing the automatic notch command update

In [DSP 02-05](../data/stock-2022-12.toml), the sole direct call to
`dsp_auto_notch_update` (`0x11806ccc`) found in the stock image is at
`0x118072cc` in `dsp_auto_notch_run`. The AF filter chain calls that runner
at `0x1180928c`. These call sites are static evidence: the [RX stock
probe](../data/dsp-reports.toml) enters the updater directly and checks
its leaf return without executing either caller.

- **Hit:** The updater compares the signed halfword in command slot `0x46`
  with the unsigned cached halfword at `0x11822006`. On equality it reads
  each halfword once and does not write RAM. A repeated command `1` hits
  after the preceding miss, even with altered working state.
- **Zero miss:** It rereads the command and clears only the cached
  halfword. The tested transition from nonzero to zero leaves the rest of
  the state alone, and the next zero is a hit.
- **Nonzero miss:** It rereads and saves the full command halfword, then
  resets selected state. A change from `0x0001` to `0x0101` takes this path.
  A supplied `0x8000` matches the cache's raw bits but still misses because
  the operands have different signedness.

The nonzero path clears three spans per bank, starting at offsets `+0x40c`,
`+0x90c` and `+0x00c`, of 512, 896 and 1,024 bytes respectively. It clears
selected header fields and writes the `+0xe14` word to zero in bank 0 and
binary32 one in bank 1. It also clears the 64-byte adaptation header, the
frame counter and the adaptation flag, and sets the leakage word to
`0x3f7ffff8`. The work buffer, delay ring, ring index, step word and gaps
between the reset spans retain their supplied values.

The [TypeScript checker](../tools/dsp/rx-auto-notch-update.ts) checks all
ordered memory accesses and the guarded RAM state after 30 calls across
two seeds: 10 hits, six zero misses and 14 nonzero misses. The probe
injects live state between calls; it does not execute adaptation,
filter samples, or run the full DNF block. The result is bounded `cpu`
evidence for the command update, not hardware behavior or a notch
response measurement.

### Executing the automatic notch runner with prepared filter returns

The [RX stock report](../data/dsp-reports.toml) enters DSP 02-05 at
`0x118072c0` with 48 finite synthetic words at incoming A4. The static
AF-chain call at `0x1180928c` does not run. The runner calls the stock
command updater before checking its frame counter. A zero-command miss
clears the cache but leaves the preexisting counter and flag for the
runner to use. The tested nonzero miss resets those fields and takes the
counter-zero arm on the same call.

| Counter after update | Checked transition before the sample path |
| --- | --- |
| 0 | Call the stock adaptation reset at `0x11806b74`, then set the counter to 1. This helper is a reset, not the per-sample adaptation. |
| 1 | The stock table points at `0x118073ac`. That arm did not execute. |
| 2 | Add binary32 0.0008 to the step word. The tested sum below one leaves the counter at 2; the sum above one sets it to 3 and writes opposite gain increments. Flipping the flag swaps the signs of those increments. |
| 3 | Compare gain at bank offset `+0xe14` with one, in bank 1 for flag zero or bank 0 for flag one. The tested gain below one holds 3; a gain of one sets the counter to 1. |
| Above 3 | Skip the table and write zero to the counter, without an adaptation reset on that call. |

Both bypass and enabled trials reach the common sample path. The runner
clips input to the interval from binary32 −0.9 to +0.9, then selects the
leakage word based on whether it clipped any word. Each input word is
clipped, doubled and followed by a zero in the 96-word work block.
Six linked stock biquads alternate between two stack buffers. They use
synthetic coefficients, not the radio's table. A linked stock `memcpy`
saves the result in a third buffer;
the runner also writes the result to the 2,048-word ring and advances its
index by 96 modulo 2,048, including tested wraps.

Both bypass and enabled trials request two `dsp_auto_notch_filter`
calls. Relative to the runner's local stack pointer, their arguments are:

| Call site | A4: bank | B4: source | A6: destination |
| --- | --- | --- | --- |
| `0x118076f0` | `0x11822000` | `+0x008` | `+0x188` |
| `0x11807704` | `0x11822e1c` | `+0x308` | `+0x488` |

The filter bodies do **not** execute in these trials. The probe records
their arguments and input digests, supplies two different blocks, and
lets the caller continue through prepared returns. A zero cached
halfword bypasses the final mix (any input clipping has already happened).
A nonzero halfword, including `0x0100`, replaces all 48 input words with
the sum of the even elements of the two filter outputs.

The [TypeScript checker](../tools/dsp/rx-auto-notch-run.ts) checks eight
guarded calls, including two bypasses, two linked resets and 48 linked
biquads. The packet schedule specializes the indirect counter branch;
at issue the probe checks that the original branch using live B1 selects
that target. The graph-only restore placeholder is not issued; the stock
restore runs separately. This is
bounded `cpu` evidence for the runner with prepared filter outputs, not
for the adaptive math, the complete AF chain, interrupt or timing
behavior, or a physical notch response.

### Executing digital noise reduction initialization

The only direct call found in the DSP 02-05 stock call index is in
`dsp_main` at `0x11815114`. The [startup interrupt window](#executing-the-startup-interrupt-window)
checks that call boundary with a substitute return, not the initializer's
RAM effects. The [RX stock report](../data/dsp-reports.toml) runs
`dsp_dnr_init` directly from `0x1180d800`, including its return delay
window and isolated store drain. The code boundary ends at `0x1180d900`,
before the spectral step. There is no linked clear helper.

| DNR storage | Result in the two isolated calls (ranges are half-open) |
| --- | --- |
| State at `0x1182f578` | First 92 bytes cleared except for the halfword at `+0x4c`, which becomes 999. The final four bytes stay untouched. |
| Frame at `0x1182f5d8` | Clears `0x1182f5d8`–`0x1182f658` and `0x1182f7d8`–`0x1182f9d8`; leaves the 384-byte gap unchanged. |
| Noise estimate and gain at `0x1182f9d8` and `0x1182fbd8` | Clears the first 192 bytes of each, interleaving the doubleword stores; leaves 320 bytes of each unchanged. |
| Overlap and window at `0x1182fdd8` and `0x1182ffd8` | One contiguous clear ending before `0x11830098`: all 512 overlap bytes and the first 192 window bytes. The remaining window bytes and all scratch bytes stay untouched. |
| Alpha at `0x11835eb8` | Stores binary32 `0x3f7fbe77` (about 0.999); the adjacent gain floor stays unchanged. |

The [TypeScript checker](../tools/dsp/rx-dnr-init.ts) compares before and
after snapshots from two distinct nonzero RAM and register seeds, including
stack and neighboring guards, opcode `0x45`, and the return PC, link, stack
and near-data registers. Per call it requires 224 aligned doubleword events,
six word events and four halfword events in order, including the stores
issued in the return delay window. There are no memory reads or byte events.
An unaligned-capable doubleword store can appear as eight byte events in
the executor; the checker does not accept that serialization in place of
an observed aligned doubleword, even if the final bytes match.

This is `cpu` evidence for DNR initialization only. It does not execute
`dsp_dnr_update`, spectral processing, [automatic notch](#executing-notch-initialization-and-if-bank-selection),
or the full RX chain, and does not establish timing or on-radio response.

### Executing the RX mode change

The [packet probe](#executing-the-command-table-initializer) executes the
isolated mode-change routine at `0x11802f04` (`cpu`). Include its return
delay window up to, but not including, `0x11802fa8`. Starting from the
shorter function body alone can miss packet context and incorrectly run
into the following function. As with the key edges, entry is drained and
two idle advances at return let pending stores finish without a caller.

- Exercise all 90 ordered changes between distinct raw modes 0–9, twice.
  Start both CW cache entries equal to the retained command (code 11 or 4).
- The active mode changes and **only the incoming cache entry** becomes
  999. The other nine entries and the CW command are untouched. Six
  additional ranges are zeroed. The checked footprint is 1,168 bytes,
  including four bytes still pending at return.
- This verifies the invalidation that a sequential lift can obscure.
  This direct probe does not run the dispatcher, calculate new
  coefficients or measure a filter response. The [linked dispatcher probe](#executing-the-rx-if-dispatcher)
  checks when the caller invokes it and which latch value the caller uses next.

Additional opcode-anchored DSP subsystem entry points mapped in `data/map/DSP-02-05/filters.tsv` include `dsp_apf_update` (`0x11805c60`, `0x69`), `dsp_auto_notch_update` (`0x11806ccc`, `0x46`), `dsp_agc_update` (`0x11807a48`, `0x3c`–`0x3e`), `dsp_nb_update` (`0x11808308`, `0x71`–`0x72`), `dsp_tx_proc_update` (`0x11809e00`, `0x56`), `dsp_dvs_dispatch` (`0x1180adb8`, downstream of the [DVS parser](#from-dvs-commands-to-uart-notifications) for `0x47`), `dsp_manual_notch_update` (`0x1180afc0`, `0x3b`), `dsp_cw_tx_wave_shape_update` (`0x1180c240`, `0x5a`), `dsp_dnr_update` (`0x1180da0c`, `0x45`), `dsp_scope_gain_update` (`0x1180e0d0`, `0x70`), `dsp_rx_lcut_update` (`0x11810b00`, `0x67`–`0x68`), `dsp_tx_eq_run` (`0x118112c4`, `0x5c`–`0x64`), `dsp_contour_update` (`0x11811d60`, `0x4a`–`0x4c`), and `dsp_tx_passband_update` (`0x11813164`, `0x51`/`0x55`).

### Executing the DNR command-cache update

In DSP `02-05`, the sole direct caller found in the stock call index is
`dsp_af_filter_chain_run` (`0x11808c20`), at `0x11809294` between Auto Notch
and Contour. The [MAIN sender](main-dsp-protocol.md) uses opcode `0x45` for
0 (off) or levels 1–15. The [UART0 parser](#executing-the-uart0-command-parser)
accepts the enabled slot as a raw halfword at `0x11832096`. It does not call
`dsp_dnr_update`; the AF chain reads that slot later. This caller ordering
is static evidence. The trials below seed the slot directly and do not
execute the caller or parser.

The [RX stock report](../data/dsp-reports.toml) runs `dsp_dnr_update`
from `0x1180da0c` through the linked ABI save helper and stops at the first
biquad entry (`0x11811aa8`) before its body. The call packet computes
an index independently of whether the cache was written:

- The routine compares the **signed** slot value with the **unsigned**
  cached halfword at `0x1182f5c4`. On a miss it rereads the slot unsigned
  and stores the raw word in the cache. A repeated `0x7fff` hits, but
  repeated `0x8000` and `0xffff` still store the same word again.
- The separate index in `A10` is capped at 15; the raw cache is not. A
  slot value of zero, including a zero cache hit, still reaches this call
  boundary. The boundary alone does not show what later code does for off.
- Each trial checks the ordered memory accesses, seven ABI stack stores,
  both call links, and the first biquad's 48-sample input, coefficient,
  history and destination arguments. The prepared input and its guards are
  neither read nor written. Coefficient addresses are passed, but no
  coefficient data is loaded or supplied.

The [TypeScript checker](../tools/dsp/rx-dnr-update.ts) validates 60 entry
windows with two register, stack and sample setups. Only the observed
cache carries between prefixes. Across all levels, repeats and direct-RAM
out-of-range controls, it checks 46 cache stores and 16 capped indices.
This is `cpu` evidence for the control prefix, not for DNR initialization,
biquad output, frame or spectral processing, the rest of the RX chain,
interrupts, timing or on-radio behavior.

### Executing the DNR spectral helper

The only direct call found in the DSP `02-05` stock call index is from
`dsp_dnr_update` at `0x1180dc90`. Static inspection shows the caller
supplies 48 outer rows (`A12`) and 128 taps (`B10`), with the source at
`0x1182fdd8` (`A4`) and mutable tap history at `0x1182f7d8` (`B4`). The
[RX probe](../tests/ghidra/C674xProbe.java) instead enters the leaf at
`0x1180d900` with independently seeded, disjoint buffers and coefficients.
The name `dsp_dnr_spectral_step` does not establish a transform or a
frequency-bin interpretation: the leaf executes a sliding dot product
with an update to the shared history on each row.

For a row, `scale = B8 × previous`, starting with the supplied `A10`.
At tap `j` of row `i`, the leaf uses source word `x[i+j]` and computes:

```text
correction = scale × (multiplier × x[i+j])
history[j] = alpha × (history[j] + correction)
sum = sum + history[j] × x[i+j]
```

The sum starts at zero for each row. `multiplier` comes from
`0x11835ebc`: despite the older `dsp_dnr_gain_floor` name, it is not a
clamp bound. `alpha` comes from `0x11835eb8`. The leaf first clamps `sum`
to `[-10, 10]` and stores the estimate through `A8`. It subtracts that
clamped estimate from the reference (`A6`), clamps again, and stores the
residual through `B6`. That residual becomes `previous` for the next row.
The [TypeScript checker](../tools/dsp/rx-dnr-spectral.ts) models separate
binary32 rounding at each multiply, add and subtract for the tested
finite normal/zero inputs and zero rounding controls. The trials include
round-to-nearest ties, a product that rounds before cancellation, and
estimates and residuals on, inside and beyond both clamp bounds.

- A signed outer count of zero or less skips all rows and returns the
  supplied `A10` value in `A4`. The only RAM accesses are the stack save
  and reload of `B10`. With positive rows but a nonpositive signed tap
  count, the leaf stores zero estimates and still computes residuals,
  without accessing the source, history or either coefficient.
- In active rows the leaf reads each source tap twice. It rewrites the
  same tap history across rows, but leaves the source, reference,
  coefficients, sampled DNR state and seeded guards unchanged. At return
  `A4` holds the last residual, `B10` and the stack pointer are restored,
  and the transfer uses the entry link saved in `A1` rather than the
  clobbered `B3`.

The [`rx-dnr-spectral` stock report](../data/dsp-reports.toml) checks
ordered accesses within each buffer, complete before/after snapshots,
and entry and return registers across 10 isolated calls (63 rows and
6,156 tap updates), including one with the caller's dimensions. This is
`cpu` evidence for the isolated leaf with supplied inputs. It does not
run initialization or the caller, establish the caller's buffer contents
or aliasing, cover other floating-point modes or exceptional values, or
show full DNR, timing, physical noise reduction or on-radio behavior.

## Two-tier real-time RX audio pipeline (`audio-rx.tsv`)

DSP `02-05` splits receive signal processing across two execution tiers bridged by `dsp_audio_frame_ready` (`0x11825c9c`), with TX/RX mode switching polled directly from GPIO0/1 bit 28 (active-low TX line) in `dsp_tx_rx_switch_check` (`0x11803a80` → `dsp_tx_active_flag` `0x11825c86`):

1. **Tier 1 — IF / DMA block ISR (`dsp_isr_int5`, `0x11803b98`, EDMA3CC audio completion):**
   - `dsp_tx_rx_switch_check` (`0x11803a80`): [checks the previous level and mode latch](#executing-the-txrx-switch-check) before dispatching the RX or TX reset calls.
   - `dsp_scope_gain_update` (`0x1180e0d0`): [spectrum scope IF tap and gain control](#executing-the-rx-scope-gain-update) (polled via `dsp_scope_is_active` `0x1180e08c` / `dsp_scope_sample_read` `0x1180e0a0`; initialized by `dsp_scope_state_init` `0x1180e500`).
   - `dsp_agc_pwm_output` (`0x118077a0`): its [post-conversion tail](#executing-the-epwm1-compare-path) passes bits 15:8 of the limited word to the ePWM1 compare B wrapper (`dsp_epwm1_set_duty` `0x11814e60`); [AGC state](#executing-rx-agc-initialization-reset-and-command-caches) (`dsp_agc_state` `0x11832fa8`) is updated by `dsp_agc_update` (`0x11807a48`), reset by `dsp_agc_state_reset` (`0x11807884`), and initialized by `dsp_agc_init` (`0x11808194`).
   - `dsp_manual_notch_run` (`0x1180b28c`, [IF sample path](#executing-the-if-manual-notch-sample-path)): processes the IF staging block in place. See also [initialization and bank selection](#executing-notch-initialization-and-if-bank-selection) at `0x1180b694` and `0x1180afc0`.
   - [IF noise blanker](#executing-if-noise-blanker-samples) (`dsp_nb_run` `0x11808860`): [update](#executing-if-noise-blanker-setup-and-updates) first, then one biquad and `dsp_nb_process` (`0x11808500`) when enabled.
   - `dsp_rx_if_filter_run` (`0x118037ec` → [`dsp_rx_if_filter_apply`](#executing-rx-if-sample-application) `0x118032d8` → [`dsp_rx_if_filter_biquad_cascade`](#executing-the-rx-if-sample-cascade) `0x11802fa8`, plus [`dsp_rx_if_filter_am_fm_apply`](#executing-amfm-rx-if-sample-application) `0x118036e4`): per-mode selectable IF roofing/width filter bank (`0` = USB, `1` = LSB, `2` = CW-L, `3` = RTTY-L, `4` = DATA-L, `5` = AM, `6` = FM, `7` = CW-U, `8` = RTTY-U, `9` = DATA-U via `0x1181ebe4`).
2. **Tier 2 — Main-loop demodulation & AF baseband chain (`dsp_main_process_task`, `0x11804a84`):**
   - **Demodulator (`dsp_rx_demod_run` `0x11813460`, init `dsp_rx_demod_init` `0x11813440` / `dsp_rx_demod_mark_dirty` `0x11813450`):** Dispatches to the [AM envelope/quadrature demodulator](#executing-the-am-receive-envelope) (`dsp_rx_demod_am_init` `0x11815600` / `dsp_rx_demod_am_run` `0x1181562c`), the [FM phase discriminator](#executing-the-fm-phase-discriminator) (`dsp_rx_demod_fm_init` `0x118101a0` / `dsp_rx_demod_fm_run` `0x11810270`, [storing 2.4 or 4.8 at setup](#executing-rx-demodulator-setup) from `dsp_reg_fm_narrow` `0x43`), or the SSB/CW/RTTY/DATA [4-phase product demodulator](#executing-ssb-receive-quadrature) (`dsp_rx_demod_ssb_init` `0x11815760` / `dsp_rx_demod_ssb_run` `0x11815784`).
   - **Baseband AF chain (`dsp_af_filter_chain_run` `0x11808c20`, init `dsp_af_chain_init` `0x118119a0` / `dsp_af_fir_resampler_reset` `0x1181180c` / `dsp_af_stage_buf_clear` `0x11813140` / `dsp_af_output_biquad_reset` `0x1181190c` / `dsp_af_delay_ring_reset` `0x11811958`):** Executes in order:
     1. **[CW zero-beat FFT](#executing-cw-zero-beat)** (`dsp_cw_zerobeat_fft_run` `0x1180e560`, init `dsp_cw_zerobeat_init` `0x1180e520`): CW-L (`2`) and CW-U (`7`) routing is static evidence. The isolated checks follow the pitch cache and busy flag through collection and the signed `0xa2` status write.
     2. **[FM baseband & CTCSS](#executing-fm-af-and-the-ctcss-tap)**: The FM path (mode `6`) calls `dsp_fm_af_process` (`0x11810510`). Its tap (`0x1180ffa0`) collects every fifth filtered sample even for tone zero. The tap checks stop at `dsp_ctcss_detect` (`0x1180fca4`) when called. [Separate detector trials](#executing-ctcss-initialization-and-detection) check the FFT calls and status slot `0x23`.
     3. **[AM/FM AF manual notch](#executing-prepared-af-manual-notch-samples)** (`dsp_af_manual_notch_run` `0x1180ca8c`, init `dsp_af_manual_notch_init` `0x1180ca2c`): the mode window calls it in AM (`5`) and FM (`6`); the prepared runner checks `dsp_reg_manual_notch` (`0x3b`) and applies eligible banks in place.
     4. **[Auto Notch / DNF](#executing-the-automatic-notch-runner-with-prepared-filter-returns)** (`dsp_auto_notch_run` `0x118072c0`, [command update](#executing-the-automatic-notch-command-update) `0x11806ccc`, [adaptation reset](#executing-the-automatic-notch-adaptation-reset) `dsp_auto_notch_adapt` `0x11806b74`, [sample filter](#executing-the-automatic-notch-sample-filter) `dsp_auto_notch_filter` `0x11806f20`, init `dsp_auto_notch_init` `0x11807240`).
     5. **Digital Noise Reduction / DNR** (`dsp_dnr_update` `0x1180da0c`, [spectral step](#executing-the-dnr-spectral-helper) `dsp_dnr_spectral_step` `0x1180d900`, [init](#executing-digital-noise-reduction-initialization) `dsp_dnr_init` `0x1180d800`).
     6. **[Contour](#executing-rx-contour-reset-and-control)** (`dsp_contour_run` `0x11811e8c`, coeff `dsp_contour_coeff_calc` `0x11811c00`, init `dsp_contour_init` `0x11811e6c`).
     7. **[CW Audio Peak Filter / APF](#executing-cw-apf-reset-and-control)** (`dsp_apf_run` `0x1180692c`, [sample step](#executing-one-cw-apf-sample) `dsp_apf_sample_step` `0x118062d4`, process `dsp_apf_process` `0x11806570`, init `dsp_apf_init` `0x118061a4`).
     8. **RX [High-Cut](#executing-rx-high-cut) & [Low-Cut](#executing-rx-low-cut)** (`dsp_rx_hcut_run` `0x118115c8` / `dsp_rx_hcut_coeff_calc` `0x118113a0` / `dsp_rx_hcut_init` `0x11811588`, and `dsp_rx_lcut_run` `0x11810d38` / `dsp_rx_lcut_init` `0x11810cf8`).
     9. **Output FIR/biquad stages & DVS audio tap** ([stride-two FIR step](#executing-the-shared-fir-steps) `dsp_fir_step` `0x11814b50`, five output biquad sections, and DVS voice-memory hook `dsp_dvs_rx_run` `0x1180ae68`).

## TX audio chain, CW keying, and DVS EMIFA NOR voice memory (`tx-cw-dvs.tsv`)

During transmit (`dsp_tx_active_flag != 0`), `dsp_isr_int5` (`0x11803b98`) handles the [second audio slot and fade](#executing-the-int5-tx-input-and-fade) before dispatching the IF modulator. DSP codes 2, 3, 7 and 8 bypass the TX baseband chain:

- **TX baseband (`dsp_tx_baseband_run` `0x1180b8b0`, init `dsp_tx_baseband_init` `0x1180b840`):**
  1. **[DC blocker and four 32-sample biquads](#from-32-tx-samples-to-four)** produce two copies of every eighth output.
  2. **[TX speech processor](#executing-tx-speech-processor-setup-and-dispatch)** (`dsp_tx_proc_init` `0x1180a044`, `dsp_tx_proc_update` `0x11809e00`, `dsp_tx_proc_run_main` `0x1180a544`, `dsp_tx_proc_run_copy` `0x1180a3ac`, [`dsp_tx_proc_compress`](#executing-four-sample-tx-compression) `0x1180a0c4`, state `dsp_tx_proc_state` `0x11832b58`): driven by `dsp_reg_tx_proc_level` (`0x56`) and polled by MAIN via `0xa5` (`dsp_tx_proc_meter_update` `0x11809f80`).
  3. **[TX 3-band parametric equalizer](#executing-the-three-band-tx-equalizer)** (`dsp_tx_eq_run` `0x118112c4`, init `dsp_tx_eq_init` `0x118111c4`, `dsp_tx_eq_band_update` `0x118110b0`, `dsp_tx_eq_coeff_calc` `0x11810f60`): applies enabled bands in order from `dsp_reg_tx_eq1_freq`..`dsp_reg_tx_eq3_bw` (opcodes `0x5c`–`0x64`) using `dsp_biquad_iir_section`.
  4. **TX passband filter** (`dsp_tx_passband_run` `0x118132cc`, `dsp_tx_passband_apply` `0x11813200`, `dsp_tx_passband_update` `0x11813164`): driven by `dsp_reg_tx_mode` (`0x51`) and `dsp_reg_tx_passband` (`0x55`).
  5. **[FM TX pre-emphasis & CTCSS](#executing-tx-fm-pre-emphasis-and-ctcss)** (`0x11812058` → `0x11816014`): mode 6 passes the first four-word block. The slot `0x57` mixer runs between two in-place biquads.
  6. **TX tone generator** driven by `dsp_reg_tx_tone` (`0x5b`).
- **CW TX envelope (`dsp_cw_tx_env_init` `0x1180c100`, `dsp_cw_tx_key_down` `0x1180c1d0`, `dsp_cw_tx_key_up` `0x1180c208`, `dsp_cw_tx_wave_shape_update` `0x1180c240`, state `dsp_cw_tx_env_state` `0x11831a80`):** Wire value 1 uses an arithmetic ramp. Values 2/3/4 interpolate the same raised cosine with 2/4/6 subdivisions per interval, not separate attack and decay tables. See the [sample-domain prediction](#cw-envelope-prediction).
- **TX IF modulator (`dsp_tx_mod_run` `0x11815b94`, reset `dsp_tx_mod_reset` `0x11815b80`, state `dsp_tx_mod_dirty`/`dsp_tx_mod_last_mode` `0x11835ecc`–`0x11835ece`):** [Dispatches on `dsp_reg_tx_mode`](#executing-tx-modulator-dispatch) (`0x51`) to:
  - **[AM](#executing-the-am-transmit-modulator)** (`dsp_tx_mod_am_init` `0x11814ae8` / `dsp_tx_mod_am_run` `0x11814980`, mode 5)
  - **[FM](#executing-the-fm-transmit-modulator)** (`dsp_tx_mod_fm_init` `0x1181226c` / `dsp_tx_mod_fm_run` `0x118120cc`, mode 6, deviation from `dsp_reg_fm_tx_dev` `0x58`)
  - **[SSB/DATA](#executing-ssb-transmit-quadrature)** (`dsp_tx_mod_ssb_init` `0x118126c8` / `dsp_tx_mod_ssb_run` `0x118123e0`, quadrature mix followed by nine biquads, shift from `dsp_reg_tx_if_shift` `0x59`)
  - **[CW carrier](#executing-the-cw-carrier-loop)** (`dsp_tx_mod_cw_init` `0x11816400` / `dsp_tx_mod_cw_run` `0x11816470`, carrier NCO from `dsp_reg_tx_if_shift` `0x59`)
- **DVS voice memory on EMIFA CS2 NOR flash (`0x60000000`):** Controlled by `dsp_reg_dvs_cmd` (`0x47`), parsed by `dsp_dvs_cmd_parse` (`0x1180a804`), initialized by `dsp_dvs_init` (`0x1180af44`), and polled via `dsp_dvs_is_active` (`0x1180af30`, `dsp_dvs_state` `0x11833300`). [`dsp_dvs_tx_run`](#from-four-tx-floats-to-a-dvs-recording) (`0x1180ad50` → `dsp_dvs_tx_state_step` `0x1180ad00`) and [`dsp_dvs_rx_run`](#following-dvs-playback-through-the-rx-hook) (`0x1180ae68` → `dsp_dvs_dispatch` `0x1180adb8`) are the mapped TX and RX audio paths. The [erase helper](#from-dvs-erase-requests-to-completion) (`0x1180ac34`) runs separately with supplied reads. The [recording helpers](#staging-and-stopping-a-dvs-recording) append four samples (`0x1180ab28`) and flush the last group (`0x1180aa78`). For late-production `EDSP-UNIT` rev 5 compatibility with Macronix `MX29GL640EBXEI-70G`, see [Macronix `MX29GL640EBXEI-70G` sector layout and DVS compatibility](#macronix-mx29gl640ebxei-70g-sector-layout-and-dvs-compatibility).

### Numerical checks against startup data

After [Node setup](../CONTRIBUTING.md#setup), run
`mise run study dsp /path/to/AH065_V0205.dat --check-models /path/to/AH065_M_V0110.bin`.
The command prints the initializer audit before validating MAIN. The
[numerical checks](../tools/study-dsp-models.ts) compare stock DSP 02-05 with
MAIN 01-10 and independently generated curves in memory (`stock-binary`,
not audio measurements).

- At all 17 CW codes, the table at `0x1182d188` equals 32,000 plus the
  nominal MAIN width. Both `0x1182d140` and `0x1182d1d0` hold half that
  value. These numbers alone do **not** establish a sample rate.
- In all 21 SSB rows, the LSB and USB offsets are opposites and adding
  each to the shared half-value gives the corresponding center. Applying
  the CW rule instead disagrees at zero-based indices 11–13. Both MAIN
  copies (`0x1f52e` and `0x1f6f2`) agree on all 21 words. The
  [stock width sweep](../sim/tests/verify_rx_widths.py) sees CAT numbers
  12–14 become codes 11–13 on both SSB commands (`cpu`). This rules out a
  skipped code at the MAIN interface, not a difference in DSP processing.
  None of these values is a measured bandwidth.
- Compare the two CW curves below within `1e-8` absolute gain and the
  EQ/contour amplitude curve (−40 through +40 dB, one dB per step) within
  `1.2e-7` relative error. The latter is about one binary32 epsilon.
  After rounding, 95/99 cosine, 98/99 linear and 77/81 EQ entries agree
  exactly. The other nine meet those tolerances, not bit equality.

### Executing RX AGC initialization, reset and command caches

**An in-use reset clears the ADC mean, not the S-meter or PWM fields.**
The [stock probe](#executing-the-command-table-initializer) executes two
separate routines through return on DSP `02-05` (`cpu`). Offsets below
are from `dsp_agc_state` at `0x11832fa8`.

- **Initialization (`0x11808194`):** One real `dsp_memset` clears 136
  bytes (16 doubleword stores, then eight byte stores). The caller writes
  halfword **999** at `+0x04`, `+0x00`, `+0x50`, `+0x5e` and `+0x0c`.
  The other nonzero defaults are binary32 **1** at `+0x38` and `+0x64`,
  **127** at `+0x48` and **1/60** at `+0x54`. This clears the two
  [PWM tail](#executing-the-epwm1-compare-path) halfwords in the block
  but leaves their near-data copies and the separate SPI1 mean alone.
- **Reset (`0x11807884`):** Clear three words in order: the
  [SPI1 mean](#executing-spi1-and-int7) at `0x11835e68`, `+0x1c`, then
  `+0x28`. Write **20** as a halfword at `+0x02`. The sample-ready flag,
  command caches, [meter source](#executing-the-two-meter-polls) at
  `0x11832fd4` (`+0x2c`) and compare B source at `0x11832fd8` (`+0x30`)
  all survive. The isolated leaf gets two idle cycles to retire stores.

**The update compares signed command halfwords with unsigned caches.**
The probe enters `dsp_agc_update` at `0x11807a48` with the three
[command slots](#executing-the-uart0-command-parser) set directly. A
match skips the reread and replacement. Thus **999** matches immediately
on startup, but a repeated `0x8000` compares as −32768 against 32768 and
misses again. On a miss the cache gets all 16 bits.

| Slot | Cache | Additional work on a miss in this window |
| --- | --- | --- |
| `0x3c` | `+0x00` | None. |
| `0x3d` | `+0x04` | First copy the raw word to `0x11835d8c`, previously labeled a mode index. Pass `(word − 255) × 0.025f` to the power helper. |
| `0x3e` | `+0x0c` | Pass `(255 − word) × 0.025f` to the power helper. |

Both arguments use **unsigned** words. At `0x118151ac` the probe checks
argument bits and return links before supplying distinct results: **2**
for `0x3d` and **4** for `0x3e`. The caller stores **2** at `+0x08` and
**0.04** at `+0x10`. It stops before `0x11807b58`, without issuing the
temporary loop used to close the graph in the disposable import.

The `rx` shard requires the [restricted TypeScript checker](../tools/dsp/agc.ts)
to validate all 48 records from one bounded read of the 17,112-byte `agc` report.
It checks ordered accesses, extended operands and guarded RAM for two seeds.
Offline tests check the TypeScript-generated fixtures against the [Python model](../tools/dsp_agc_model.py).
Each seed repeats initialization, reset on dirty and populated state, and
nine command triples. Only the guarded RAM carries across prefix calls, not
partial stack frames. This window does not execute the power function, later
gain or filter math, or a path through to the meter or hardware.

### Executing the TX/RX switch check

The [probe](../tests/ghidra/C674xProbe.java) runs `dsp_tx_rx_switch_check`
(`0x11803a80`) separately from the INT5 prefix. Bit 28 of `IN_DATA01` is
active low: a clear bit produces TX flag 1, a set bit RX flag 0. The
routine stores this flag at `0x11825c86` on every call. Two comparisons
control the reset calls:

1. If the previous flag at `0x11825c80` matches and `0x11825c7e` is zero,
   skip the mode latch entirely. A nonzero `0x11825c7e` forces a recheck,
   not a reset. Every call clears it and saves the new flag.
2. Otherwise, compare the mode latch at `0x11825c78` with the new mode.
   Here **any nonzero value means TX**. Only a mismatch changes the latch
   and dispatches the corresponding calls.

Both paths reset the AF delay, output biquad and resampler in that order.
RX then calls APF init and marks demodulation dirty. TX calls passband
update before the three AF resets, then EQ, processor, CW envelope and
modulator setup. Both finish with TX baseband init: six calls for RX,
nine for TX. The probe records each target and substitutes an immediate
return in the disposable import. It checks the caller's writes and order,
**not** the reset routines' effects. The caller reads back the TX flag
after dispatch.

**The mute does not require a transition.** With those returns, every
TX call writes 480 to `0x11825c9e`, even if it skipped the latch read.
RX leaves the mute untouched. The [restricted TypeScript checker](../tools/dsp/audio-switch.ts)
checks 108 independent calls per seed: four GPIO words and three values
each for the previous flag, mode latch and recheck. Nonbinary values are
controls, not observations of normal operation.

A further 18 calls per seed feed the live TX flag and mute into the
[IF input window](#executing-the-int5-key-and-if-input-window). With
GP0[9] high throughout, two TX blocks each leave 448 samples muted.
The first 14 RX blocks consume the remainder and the 15th reads samples.
This isolates the TX reload from the independent key-level reload below.
The two schedules share RAM, not a continuous ISR or physical GPIO timing.
The `io` shard requires all 252 records of the 54,922-byte `switches` report.

### Executing baseband reset and TX oscillator setup

The [stock probe](../tests/ghidra/C674xProbe.java) runs three more
[switch targets](#executing-the-txrx-switch-check) in isolation. It checks
ordered data accesses, the stack pointer and return link under two register
seeds. These are separate calls, not a continuous switch or INT5 trace.

- **Both directions:** `dsp_tx_baseband_init` (`0x1180b840`) clears two
  adjacent 256-byte arrays at `0x11832230` and `0x11832330` with 64
  interleaved doubleword stores. It then clears five words at offsets
  `0x20, 0x18, 0x08, 0x28, 0x04` from B14 (`0x11835d28`), followed by
  halfwords at offsets 2 and 0. It does **not** clear the entire near-data
  block. For example, offsets `0x0c` through `0x17` receive no stores.
- **RX:** `dsp_rx_demod_mark_dirty` (`0x11813450`) writes the halfword 1
  at `0x11835eca`. There are no other data accesses.
- **TX:** `dsp_tx_mod_reset` (`0x11815b80`) saves the return link, writes
  the halfword 1 at `0x11835ecc`, runs the stock SSB initializer and
  reloads the link. Even with incoming A4 = 1, the result matches direct
  SSB setup with A4 = 0, including a sideband sign of −1.

**A zero TX IF shift has different meanings in SSB and CW.** The
[restricted TypeScript checker](../tools/dsp/mod-reset.ts) checks the wrapper
above and both standalone initializers against 15 supplied signed `0x59` values
at `0x118320be`, including both halfword limits. These controls are not
claims about the range of settings MAIN sends.

| Initializer | Cached halfword | Carrier offset | Phase calculation input |
| --- | --- | --- | --- |
| SSB `0x118126c8` | `0x11835ddc`: shift, or −150 for zero | 10 × cached value | 24000 + offset |
| CW `0x11816400` | `0x11835e80`: shift, including zero | 10 × cached value | 24000 − offset |

Each cache write is **two bytes**, not four. SSB reads a nonzero command
twice and zero once. Zero and explicit −150 produce identical final SSB
state, but the carrier store falls on opposite sides of the first state
clear. The [SSB sample routine](#executing-ssb-transmit-quadrature) can
then replace the cached −150 with the raw zero. Direct SSB setup stores
−1.0 for A4 = 0 and +1.0 for 1, −1 and `0x10000`; this sign does not
change the phase increment. Both SSB phases and 16 bytes of working
state are cleared. CW clears its single phase.

For either initializer, multiply the last column by `f32(1 / 96000)`,
round to binary32, double, then multiply by `f32(π)` and round again.
Dividing by 96000 instead of multiplying by the rounded reciprocal changes
the result at an input of 23300. The constants do not establish a physical
sample rate. The probe allows two idle advances to retire pending stores
on isolated leaf returns. The [CW sample loop](#executing-the-cw-carrier-loop)
runs separately. The `io` shard requires all 184 records of the 17,506-byte
`mod-resets` report.

### Executing the shared NCO steps and fast trigonometry

**Both oscillators sample the new phase** (`cpu`, DSP `02-05`). A4 points
at one binary32 phase word in radians and B4 supplies the step. Starting
at 0.25 with step 0.5 and starting at 0.5 with step 0.25 both pass 0.75
to the fast math helper. Reducing just the first step to 0.25 passes 0.5
instead. The helper's A4 result is also the oscillator's return value.

| Step | Fast target | Return to step |
| --- | --- | --- |
| `dsp_nco_sin_step` `0x118147e0` | `dsp_math_sinf` `0x11815ef4` | `0x118148aa` |
| `dsp_nco_cos_step` `0x118148b0` | `dsp_math_cosf` `0x11815dc0` | `0x11814976` |

**Step gate and wrap.** Write `T = f32(2π)`. The tested range includes
both 0 and T. The next float above T, −0.5 and the negative minimum normal
return **+0 even for cosine**, without a phase load, phase store or math
call. The two floats immediately adjacent to zero (subnormals) behave like
zero steps at phase 0.5. In a sequence starting at 0.25, steps 0.5, −0.5,
0.25 leave 0.75, 0.75, 1.0 in the same word.

An accepted step loads the phase once and stores the rounded sum. Only
if the sum exceeds T or is negative is there a second store: subtract or
add T repeatedly, rounding after each operation, then store the final
phase. T + T leaves T, not zero. At T, adding 2⁻²³ still stores T, but
adding 2⁻²² rounds up to the next float and wraps to 2⁻²¹. Starting at
−0.5, the step just below 0.5 wraps back to T while 0.5 gives zero.
Synthetic sums 21 and −19 distinguish repeated rounding from a single
remainder operation in both directions.

**Fast math.** For sine use the magnitude, retaining the input sign for
later. For cosine first add `f32(π/2)` to the magnitude and round. Multiply
by `f32(1/π)` and round the binary32 product to the nearest integer `n`,
ties to even. Subtract `n` times 3.140625, then `n` times `f32(π − 3.140625)`,
rounding products and differences separately. Below magnitude 2⁻¹² the
signed residue alone supplies the sample before sign correction. Otherwise
the [TypeScript model](../tools/dsp/nco-math.ts) adds an odd polynomial correction.
Odd `n` flips the sign, as does a negative input sign for sine, including
−0. The [Node test](../tests/dsp/nco-math.test.ts) checks the folds and
samples at each quarter turn and its two neighbors against host sine of
the reduced angle. Direct host trigonometry is not bit-exact: at 1.25 the
fast cosine is five binary32 steps below rounded cosine.

**Boundary.** The [probe](../tests/ghidra/C674xProbe.java) runs 120 steps
with 108 real linked calls and 184 isolated fast calls under two register
seeds, with zero floating-point control registers. The
[report catalog](../data/dsp-reports.toml) routes the 30,708-byte `nco-math`
report to TypeScript in the TX shard. The checker compares the folded
argument, integer, residue, small-residue selector, links and results
word for word. Each step saves and reloads B3 at the incoming stack pointer;
B15 is eight bytes lower at the math call. The fast targets make no data
accesses. The checker verifies ordered accesses and guards around the stack
slot and synthetic phase word. These bounded controls do not exercise
nonfinite or very large phases, the [RTS cosine](#executing-the-rts-cosine)
or [APF sine](#executing-one-cw-apf-sample), oscillator callers or radio
hardware.

The [shared Python oscillator helpers](../tools/dsp_nco_model.py) still
model TX FM, FM subtone and SSB, but no longer generate or check a separate
`nco-math` report. The TypeScript test pins the bytes and record boundaries
of the former Python schedule.

### Executing TX modulator dispatch

The [probe](../tests/ghidra/C674xProbe.java) runs `dsp_tx_mod_run`
(`0x11815b94`) and all four stock initializers. Only the four sample
routines return immediately in the disposable import. Three distinct
sentinels X, Y and Z enter in A4, B4 and A6. The table shows their
positions at the sample calls; the probe does not dereference them.

| DSP `0x51` | Initializer | Sample target | Register routing |
| --- | --- | --- | --- |
| 0, 4 | SSB `0x118126c8`, A4 = 1 (sign +1) | `0x118123e0` | A4/B4/A6 = X/Y/Z |
| 1, 9 | SSB `0x118126c8`, A4 = 0 (sign −1) | `0x118123e0` | A4/B4/A6 = X/Y/Z |
| 2, 3, 7, 8 | CW `0x11816400` | `0x11816470` | A4 = Z |
| 5 | AM `0x11814ae8` | `0x11814980` | A4/B4 = X/Z |
| 6 | FM `0x1181226c` | `0x118120cc` | A4/B4 = X/Z |

The dispatcher reads the previous code at `0x11835ece`, the command
word, then the dirty halfword at `0x11835ecc`. It always stores the new
code and `dirty | (previous != code)`. Any nonzero result calls the
initializer. Even a change **within** one row, such as 2 → 3, qualifies.
There is always one sample call, followed by a zero store to the dirty
halfword. With an unchanged code and dirty = 0 there are two zero stores
and no initializer.

AM setup clears the phase at `0x11835ed0` and the two DC blocker words at
`0x11833428`. FM clears the auxiliary word at `0x11835dc4`, the **halfword**
at `0x11835dcc`, gain, phase increment, both doublewords of pre-emphasis
history at `0x11833208` and finally the phase. The [restricted TypeScript checker](../tools/dsp/mod-dispatch.ts)
also checks the [SSB and CW stores](#executing-baseband-reset-and-tx-oscillator-setup)
in their caller, with shift 0 for the zero seed and 70 for the other.

Each seed covers all 14 × 14 previous/current pairs and dirty words 0,
1, 2 and `0x8000`. The four additional codes 10, `0x105`, `0x8000` and
`0xffff` all take the SSB route with A4 = 0 at initialization. These
are controls, not additional operating modes. The `io` shard requires all
1,568 records of the 347,252-byte `mod-dispatch` report.

**Do not equate the FM target with a front-panel FM selection.** In the
[paired MAIN/PANEL PTT trials](main-dsp-protocol.md#tx-passband-command-0x55),
AM and FM both produced DSP code 5. Supplying 5 here selects the AM
routines, not the FM routines. The [MAIN mode producer](main-dsp-protocol.md#rx-and-tx-mode-commands-0x31-and-0x51)
reads 5 from separate AM and FM entries before the DSP mock sees a
command. [Separate Port D outputs](main-rf-tx.md#am-and-fm-selection-on-port-d)
distinguish AM from FM on MAIN. The [MAIN deviation control and Yaesu block diagram](main-rf-tx.md#fm-deviation-on-port-a)
provide separate evidence for an analog FM path, not a DSP code 6 command.

### Executing the CW carrier loop

**A changed shift restarts the oscillator. An unchanged shift resumes from
the saved phase and step** at `dsp_tx_mod_cw_run` (`0x11816470`,
DSP `02-05`, `cpu`). The loop writes 32 consecutive binary32 samples at
incoming A4. Rotating three guarded buffers through A4, B4 and A6 changes
which one receives the block. Neither of the other two is read or written.

The routine reads the `0x59` halfword at `0x118320be` and then the cache
at `0x11835e80`. The change from 186 to −70 affects only the high byte,
yet calls [CW setup](#executing-baseband-reset-and-tx-oscillator-setup).
Setup rereads the command, clears phase, caches the signed shift and
stores the carrier offset. Its last store, the increment at `0x11835e88`,
retires **after** the return to `0x11816492` but before the first increment
load. A second −70 block starts from the first block's final phase even
with a different output buffer. On an initial hit with deliberately
inconsistent state, phase 1 and step 0.25 give 1.25 at the first cosine
call. There is no carrier read or recalculation.

For each sample the loop reloads the increment and calls
[`dsp_nco_cos_step`](#executing-the-shared-nco-steps-and-fast-trigonometry)
with A4 = `0x11835e8c` (phase) and B4 = increment. The return at `0x118164b4`
supplies the value for `f32(sample × f32(0.03))`. Each output store precedes
the next increment load; the last precedes register restore. At shift zero,
the [numeric controls](../tests/dsp/tx-cw.test.ts) distinguish rounding the
scale first from using double precision 0.03. After 32 steps the phase
is 2⁻²¹, not the zero predicted by eight exact revolutions.

| Supplied shift | Step after setup | Result over 32 samples |
| --- | --- | --- |
| 2399, −7199 | Just inside the lower or upper limit | Phase advances and fast cosine runs each time. |
| 2400, −7200 | Zero or `f32(2π)` | All samples equal `f32(0.03)` but the final phases differ: zero versus a full turn. |
| 2401, −7201 | Negative or above one turn | All samples are +0. No step accesses phase or calls fast cosine. |

**Scope.** The [probe](../tests/ghidra/C674xProbe.java) runs 24 blocks
under two register seeds, including separate cache hits with rejected
steps and nonzero phase. The stock `tx-cw` report is checked by the
[TypeScript checker](../tools/dsp/tx-cw.ts) in the TX probe group. It checks
ordered accesses, links and guarded memory for 18 initializations, 768
steps and 576 fast cosine calls.

The compiler cannot resolve the nested return in one schedule. A temporary
B3 return reconnects the loop only after the stock step, including fast
cosine for accepted steps, returns on the same state. The stock register
restore runs separately. No sample is supplied. These finite synthetic
controls start at the CW entry, not at the dispatcher. They do not
establish MAIN settings, continuity through keying, physical frequency,
timing or hardware behavior.

### Executing SSB transmit quadrature

**The SSB routine mixes two channels first, then filters one stream.**
`dsp_tx_mod_ssb_run` (`0x118123e0`, DSP `02-05`, `cpu`) reads 32 floats
from each buffer addressed by A4 and B4, leaving both intact. It writes
32 outputs through A6. The [INT5](#executing-the-int5-tx-input-and-fade)
and [dispatch](#executing-tx-modulator-dispatch) checks separately establish
X/Y/Z routing for DSP codes 0, 1, 4 and 9. Here the probe supplies
X = `0x11825f20`, Y = `0x11825fa0` and Z = `0x11826020` and, as a control,
rotates them to Z/X/Y. It does not run the callers or establish how they
generate the two input signals.

**A zero shift does not keep the setup default.** The routine reads the
signed cache at `0x11835ddc` and command `0x59` at `0x118320be`. On a
mismatch it rereads the command, caches it unchanged, writes ten times
that value at `0x11835de0` and updates the step at `0x11835de4` using the
[setup calculation](#executing-baseband-reset-and-tx-oscillator-setup).
There is no call to setup or clear of either phase or the filter state.

| Supplied state and successive commands | Result |
| --- | --- |
| Cache −150 and cleared phases as after setup for zero; 0, 0, −150 | The first zero replaces −150 with 0 and sets the step to `f32(π/2)`. The next zero is a hit. Explicit −150 restores the offset −1500. |
| Cache 186 but offset −7.5, step 0.25 and phases 0.625 and 1.125; 186, −70, −70, 0 | The hit uses 0.25, giving first angles 0.875 and 1.375. Changing only the high byte refreshes the step from 23300. Both phases carry through the change, the silent repeat and the return to zero shift. |

For each pair, round constants and every arithmetic operation to binary32:

1. Two calls to `dsp_dc_blocker_step` (`0x11811a70`) compute
   `d = (input + 0.999 × previous d) − previous input`. The A4 channel
   uses the pair at `0x118333d0`, the B4 channel the pair at `0x118333d8`.
2. The loop reloads the same step before each [oscillator call](#executing-the-shared-nco-steps-and-fast-trigonometry).
   Cosine advances `0x11835de8`, then sine advances `0x11835dec`. Both
   sample the **updated** phase.
3. With the supplied sign `s` (+1 or −1) at `0x11835df0`, the mix is
   `0.281 × ((dA × cosine) + s × (dB × sine))`. Opposite signs with the
   same asymmetric inputs reverse only the sine term. The [numeric controls](../tests/dsp/tx-ssb.test.ts)
   distinguish rounding the sum before scaling from scaling each term.

**All nine sections follow that sum.** With entry B15 = `0x11835d08`,
the first eight calls to `0x11811aa8` alternate between `0x11835bc8`
(the mixed block) and `0x11835c48`. The ninth reads `0x11835bc8` and
writes the A6 buffer. Section `j` (0–8) uses a numerator triple at
`0x11832a38 + 12j`, a denominator pair at `0x11832aa8 + 8j` and a history
pair at `0x11831068 + 8j`. The first five history addresses also occur
in [AM](#executing-the-am-transmit-modulator). These calls show one
post-mix cascade, not a pair of Hilbert filters. They do not establish
a Hilbert response or the upstream modulation scheme.

After the last history store, an in-place pass clamps all 32 outputs to
±`f32(0.99)`. It reads six words before the first store. Seeding the ninth
history with `127/128` and `−1.25` produces two positive clamps and one
negative clamp in the first seeded block. Two of those three magnitudes
are below 1 even before the clamp.

**Scope.** The [probe](../tests/ghidra/C674xProbe.java) runs ten supplied
blocks under two register seeds. The save, 640 DC calls and 90 sections
run with the caller. The 320 cosine and 320 sine steps run with their
stock fast math on the same state before return bridges resume the loop.
The stock restore runs separately through the dispatcher link `0x11815c7a`.
The [stock TX catalog](../data/dsp-reports.toml) requires the 311,982-byte
`tx-ssb` report, written beside the gain-math output (`args[37]`) without
adding a probe argument. The [TypeScript checker](../tools/dsp/tx-ssb.ts)
verifies the combined SHA-256 of the 108-byte numerator and 72-byte
denominator prefix, then compares ten blocks of ordered accesses, links
and guarded memory. Block lengths follow the shift-cache and phase paths;
the cascade coefficients change values, not the access schedule. The
stock route requires zero synthetic blocks and ten stock blocks.

Before dispatch, the [runner](../tools/check_dsp_execution.py) compares the
prefix on those same bytes with the independently decoded `.cinit` records.
TypeScript predicts the sample blocks; Python no longer duplicates that
prediction. The [offline controls](../tests/dsp/tx-ssb.test.ts) pin the raw
and length-framed synthetic report and reject all 18 damaged payloads from
the former Python tests. A valid report with missing, truncated or wrong
external tables fails the independent prefix comparison, not the sample
prediction. These checks do not establish continuous operation, physical
frequency, timing or radio behavior.

### Executing the AM transmit modulator

**Mode 5 reads 32 floats from X and writes 32 to Z.** The DSP `02-05`
`cpu` check starts at `dsp_tx_mod_am_run` (`0x11814980`), supplying the
[dispatcher’s X/Z pair](#executing-tx-modulator-dispatch) in A4/B4 with
the [INT5 buffer addresses](#executing-the-int5-tx-input-and-fade).
X (`0x11825f20`) stays intact and Y (`0x11825fa0`) is untouched.
Only the final filter accesses Z (`0x11826020`). It writes the first
two results and reads them back, not the incoming contents of Z.

For each input `x`, constants and each arithmetic operation round to
binary32, in this order:

1. `dsp_dc_blocker_step` (`0x11811a70`) returns
   `d = (x + 0.999 × previous d) − previous x`. The two words at
   `0x11833428` become `x, d`.
2. The [cosine step](#executing-the-shared-nco-steps-and-fast-trigonometry)
   at `0x118148b0` advances `0x11835ed0` by a rounded π/2 and samples the
   new phase. From zero, step 4 leaves a full turn, step 5 lands one
   binary32 value above π/2 rounded to single precision, and step 8
   leaves 2⁻²¹ radians. Repeating a four-entry carrier table would differ.
3. The signed envelope is `1 + (6.23 × d)`. The first filter receives
   `(cosine × envelope) × 0.02`. The [synthetic controls](../tests/dsp/tx-am.test.ts)
   distinguish subtracting before adding in the DC step, fusing the
   envelope multiply and add, clamping negative envelopes and scaling
   before multiplying by the carrier.

**All five calls reach `dsp_biquad_iir_section` (`0x11811aa8`).** With
entry B15 = `0x11835d08`, the mixed block starts at `0x11835bd0`. The
first four 32-word sections alternate between that buffer and `0x11835c50`.
The fifth reads `0x11835bd0` and writes Z. For section `j` from 0 to 4,
the numerator triple starts at `0x11832af0 + 12j`, the denominator pair
at `0x11832b30 + 8j` and its own history pair at `0x11831068 + 8j`.
The second history store follows each return to the caller.

The [probe](../tests/ghidra/C674xProbe.java) runs silence and changing
signed samples with clear state, then the same changing samples with
nonzero DC and filter histories and phase 5/8. A silent follow-on keeps
all three kinds of state. The last two blocks end at 5/8 + 2⁻¹⁸ and
5/8 + 2⁻¹⁷ radians, respectively. The [TypeScript checker](../tools/dsp/tx-am.ts)
checks ordered accesses, call arguments and results, guards and the
return to `0x11815c60` across 128 DC steps, 128 cosine steps with fast
cosine and 20 sections. The save, DC and biquad calls run with the
sample loop. The nested oscillator and fast cosine run on the same state
in a separate schedule before a return bridge resumes AM. The stock
register restore also runs separately. No math result is supplied.

The [stock catalog](../data/dsp-reports.toml) requires the TX shard to check
`tx-am`: 61,824 bytes, with a 60-byte numerator and a 40-byte denominator
followed by four 15,431-byte blocks. The checker verifies one SHA-256 over
the ordered `.cinit` payloads without padding before using the coefficients.
It also accepts five synthetic unit delays for offline tests, but the stock
route requires `syntheticBlocks=0` and `stockBlocks=4`. The
[offline tests](../tests/dsp/tx-am.test.ts) also show that a self-consistent
report with a different synthetic denominator cannot supply its own
coefficients. This check starts at the AM sample entry, not at INT5 or setup. It
does not establish the physical sample rate or test transmitted audio or RF.

### Executing the FM transmit modulator

**Changing deviation does not restart phase.** The DSP `02-05` `cpu`
check starts at `dsp_tx_mod_fm_run` (`0x118120cc`), not at the
[mode 6 dispatcher or initializer](#executing-tx-modulator-dispatch).
It reads 32 floats from A4 and writes 32 to B4. With the dispatcher's
arguments, X (`0x11825f20`) is the source and Z (`0x11826020`) the
output. Swapping them and pointing A6 at Y (`0x11825fa0`) reverses the
transfer. The source stays intact and neither trial accesses Y.

The entry reads the cache halfword at `0x11835dcc`, then command `0x58`
at `0x118320bc`. On a mismatch it rereads the command and stores the
halfword, gain (`0x11835dd0`) and increment (`0x11835dd4`), in that order.
For signed command `d`, the [TypeScript checker](../tools/dsp/tx-fm.ts) matches
`gain = d × (500 / 17)` and `increment = (gain × (1 / 96000)) × (2π)`,
rounding each constant and operation to binary32. At 220, dividing the
gain by 96000 instead of multiplying by the rounded reciprocal differs.
The increment is a scale for the input, **not** the entire oscillator step.

After one initial increment read, each sample proceeds as follows:

1. Read `x`, reload the increment and form `π/2 + ((1.4 × x) × increment)`
   with the same rounding rule. The [numeric controls](../tests/dsp/tx-fm.test.ts)
   distinguish multiplying `x` by the increment first.
2. Call [`dsp_nco_cos_step`](#executing-the-shared-nco-steps-and-fast-trigonometry)
   with A4 = `0x11835dd8` (phase) and B4 = step. Accepted steps sample
   the updated phase. A negative step returns +0 without accessing phase.
3. Multiply the result at `0x1181224c` by rounded `0.07315`. Store the
   rounded product before loading the next input.

| Supplied `0x58` sequence | Observation |
| --- | --- |
| 0, 220, 220, 0 | Starting with clear state, even changing signed inputs give quarter-turn steps at zero deviation. After 32 steps the phase is 2⁻²¹. The last change clears the scale, not the phase. |
| 220, 476, 476, −1024 | An initial hit uses the supplied increment 0.25 without reading the deliberately inconsistent gain −7.5. Changing only the high byte refreshes both words. The synthetic negative command gives seven rejected steps and seven zero outputs. |

The third block in **each** sequence supplies silence. Both resume at
the preceding phase and end 2⁻¹⁸ above it after 32 rounded quarter turns.
The [stock report catalog](../data/dsp-reports.toml) requires the TX shard's
48,296-byte `tx-fm` report to pass the TypeScript checker. The
[probe](../tests/ghidra/C674xProbe.java) and checker cover eight blocks,
four updates, 256 steps and 249 fast cosine calls, including ordered
accesses, buffer and state guards and the return to `0x11815c48`. The
[synthetic tests](../tests/dsp/tx-fm.test.ts) pin the order, boundaries and
bytes of all eight blocks and preserve all 18 rejection cases from the
retired Python FM model. The nested step and fast cosine run on the same
state before a return bridge resumes FM; the stock register restore runs
separately. No cosine result is supplied.

These calls use disjoint buffers and supplied samples, not INT5 or the
four-word [pre-emphasis and CTCSS path](#executing-tx-fm-pre-emphasis-and-ctcss).
They do not establish a continuous audio path, a MAIN command sequence
for front-panel FM, physical frequency, timing or radio behavior.

### Executing TX passband setup and the shared AF resets

The first four TX targets above also run as **separate stock routines**
in the [probe](../tests/ghidra/C674xProbe.java). The switch test still
uses immediate returns. Here the calls share RAM and registers in dispatch
order, without running the switch caller or the remaining TX targets.

**Passband setup** (`0x11813164`) reads two command halfwords: TX mode
(`0x51`) and passband (`0x55`). The probe supplies no other command words.
Across modes 0–9, selectors 0–6 choose their own filter. The higher words
tested (7, 8, 255, 256, 32767, 32768 and 65535) all choose filter 3.
These include synthetic inputs, not additional menu settings. The probe
executes 140 setup calls for each of two register seeds, using the
initialized pointer and count tables from the private image.

| Address | Setup effect |
| --- | --- |
| `0x11831560` | Store current mode. |
| `0x11831562` | Fill ten halfwords with 999, then overwrite the current mode's slot with the **selected filter index**, not the raw out-of-range selector. |
| `0x11831576` | Store the section count (8, 8, 9, 9, 11, 4 or 4) and the two coefficient pointers at `+2` and `+6`. |
| `0x11831580` | Clear 128 history bytes before the cache writes, upper eight bytes of each 16-byte group first. |

**AF resets.** After mode 9, selector 6, the probe calls the three common
resets without reseeding memory. The 32 bytes at `0x11831560..0x1183157f`
survive unchanged, although both adjacent regions are cleared:

1. Delay reset (`0x11811958`) clears the 512-word ring, then the count,
   read index, mode latch and write index.
2. Output biquad reset (`0x1181190c`) clears five 32-byte histories at
   `0x118310b0..0x1183114f`.
3. Resampler reset (`0x1181180c`) clears the preceding 144 bytes. It
   calls `dsp_fir_init` twice. Each call clears 71 words and writes a
   four-word descriptor: delay pointer, shared coefficient pointer
   `0x11831150`, delay length 71 and index zero. The caller clears both lines
   **again**, then the 288-byte staging ring at `0x11831440..0x1183155f`,
   its indices and the two DC blocker words at `0x11832228`. Finally
   `dsp_af_stage_buf_clear` (`0x11813140`) clears all 128 history bytes in ascending order.

The passband and delay leaves get two idle advances for pending stores.
After the resampler's final call, the probe checks the link and five idle
cycles, then runs the stock register restore separately. The temporary
loop at the restore entry never executes. These checks cover setup and
reset writes, not filter response, a continuous ISR or radio timing.

The `io` shard requires the [cataloged](../data/dsp-reports.toml) `filters`
report (285,646 bytes, 282 records) to pass the [restricted TypeScript
checker](../tools/dsp/passband.ts) after one bounded read. The [offline
tests](../tests/dsp/passband.test.ts) pin both seeds' setup and reset
records and preserve the retired Python checker's rejection cases.

### Executing boot AF and RX cut initialization

**Boot clears the AF delay ring last, not first.** The DSP `02-05`
[stock probe](#executing-the-command-table-initializer) executes three
initializers separately through return (`cpu`). A separate [startup check](#executing-the-startup-interrupt-window)
uses return substitutes at these dispatches. `dsp_main` calls the AF
initializer at `0x118150dc`, runs other setup, then calls High-Cut and
Low-Cut back to back at `0x1181510c` and `0x11815110`.

1. `dsp_af_chain_init` (`0x118119a0`) clears five 32-byte histories
   at `0x118310b0`, then two interleaved 72-byte spans at `0x11831020`
   and `0x11831068`. Its call to `dsp_af_fir_resampler_reset` **clears
   those 144 bytes again**. The [shared reset](#executing-tx-passband-setup-and-the-shared-af-resets)
   runs on the caller's live state, including both FIR initializers,
   the stage clear and the separate stock register restore. A synthetic
   return edge resumes the caller at `0x11811a28` because the scheduler
   cannot nest `CALLP`.
2. The caller then clears all 2,048 bytes at `0x1182a8a0` in ascending
   doublewords. It clears the halfwords in `0x11835e98..0x11835e9f`
   in this order: **mode, read index, count, write index**. The
   [switch](#executing-the-txrx-switch-check)
   dispatches a separate delay reset before the biquads and resampler;
   that reset clears **count, read index, mode, write index**.

**The two cut blocks finish alike, but the sentinel order is reversed.**
Each initializer calls the stock `dsp_memset` once with zero and length
96. Twelve doubleword stores precede two **halfword** stores of 999.
The remaining 92 bytes stay zero. Neither call touches the other block.

| Entry | Cleared bytes (inclusive) | Sentinel offsets in order |
| --- | --- | --- |
| High-Cut `0x11811588` | `0x11833108..0x11833167` | `+8`, `+0` |
| Low-Cut `0x11810cf8` | `0x118330a8..0x11833107` | `+0`, `+8` |

The [stock checker](../tools/dsp_af_cut_init_model.py) compares links,
ordered accesses and guarded RAM for two register seeds. Each trial
starts with address-dependent nonzero bytes and repeats the routine
without reseeding (12 calls). It predicts the final bytes by extent;
the [Node model](../tools/dsp/af-cut-init.ts) instead replays the stores
for the [synthetic tests](../tests/dsp/af-cut-init.test.ts).
The four-byte gaps at `0x118312fc` and `0x1183143c`,
the 144 bytes at `0x11831150` and the 32-byte passband cache retain their
initial patterns. This does not test general `memset` behavior, coefficient
calculations, sample processing, continuous startup or hardware.

### Executing RX Low-Cut

**Bypass replaces the output, not the calculation.** In seven of 22
DSP `02-05` calls (`cpu`), `dsp_rx_lcut_run` (`0x11810d38`) writes 48
filtered samples and advances the history, then copies the 48 original
samples over the destination. Both the direct path and the two-section
path do this. The [probe](../tests/ghidra/C674xProbe.java) supplies
separate input (A4) and output (B4) buffers, swapping their roles for the
second register seed. It checks both sets of writes, not just the final
bytes.

**Two raw cache keys.** Each call enters `dsp_rx_lcut_update`
(`0x11810b00`, link `0x11810d4c`). Offsets below are from `0x118330a8`.
The updater compares slot `0x67` (`0x118320da`) with `+0` first. Only on
equality does it compare `0x68` (`0x118320dc`) with `+8`. Either miss
reloads and stores **both** halfwords.

| Controls supplied between calls | Observed effect |
| --- | --- |
| Same pair (six hits) | No Low-Cut state stores by the updater. An impulse followed by silence carries the direct history forward. Even a supplied hit for `19/0` with scale `−7.5` and gate zero leaves both fields alone and ends in a copy. |
| Changed nonzero frequency, or slope alone at nonzero frequency (11 misses) | Clear `+24..+47` and rebuild both coefficient sets, then store gate 1 at `+10`. The float at `+4` is 100 for codes 1 and 2, 150 for 3, 250 for 5, 950 for 19 and 1000 for 20 and 21. Both `1 → 2` and `20 → 21` rebuild despite equal scales. |
| Frequency changes to zero, or slope alone changes at zero (five misses) | Write scale and gate zero without clearing histories or recalculating coefficients. The sample path still uses the cached slope and existing coefficients before testing the gate. |

**Sample paths.** Slope zero selects a direct recurrence (ten blocks).
Multiply the previous and current inputs by `+12` and `+16`, add the
products, then add the previous output times `+20`, rounding each step
to binary32. Each output is reread; the input and filtered output become
`+24` and `+28`. With slope 1 or the synthetic `0x0100`, two linked calls
to `dsp_biquad_iir_section` (`0x11811aa8`) use numerator triples at
`+48/+60`, denominator pairs at `+72/+80` and history pairs at
`+24/+32`. The first writes a temporary stack buffer, the second writes
the destination. Each section's second history store follows its return.

**Arithmetic and scope.** The first series supplies the [boot result](#executing-boot-af-and-rx-cut-initialization);
the second supplies synthetic coefficients and histories for the initial
hit. Write `f` for binary32 rounding and `a = f(scale × f(π))`. Each
rebuild computes the direct gain `f(24000 × f(1 / f(24000 + 2a)))`.
The ratio `f(a / 12000)` gives the [RTS tangent](#executing-rts-tangent)
argument for the two sections. The updater calls [software division](#executing-software-division)
seven times and the tangent calls it once more. No helper results are
supplied. Separate stock schedules share registers and RAM across synthetic
return edges for the update and math calls. Both restores run separately
after five idle cycles. Decoding reaches the neighboring initializer and
TX EQ but executes neither.

The [Python oracle](../tools/dsp_rx_low_cut_model.py) and [standalone Node model](../tools/dsp/rx-low-cut.ts)
check helper operands and returns, ordered caller and section accesses,
guards and saved state. The [offline tests](../tests/dsp/rx-low-cut.test.ts)
use synthetic tangent terms. These calls don't run UART dispatch, the
surrounding AF chain or continuous audio, or establish menu limits,
timing, physical filter response or hardware behavior.

### Executing RX High-Cut

**High-Cut and [Low-Cut](#executing-rx-low-cut) assign their direct taps
in opposite order.** On DSP `02-05` (`cpu`), `dsp_rx_hcut_run`
(`0x118115c8`) uses `+12` for the **current** input and `+16` for the
previous one, relative to `0x11833108`. Rebuilding writes the same
positive gain to both, hiding the distinction. A supplied `19/0` cache
hit with unequal taps reveals it: the first filtered write matches only
this order, even though a later bypass copy replaces that sample.

**Raw commands, signed scale.** All 31 blocks call `dsp_rx_hcut_coeff_calc`
(`0x118113a0`, link `0x118115d8`). It compares slot `0x65` (`0x118320d6`)
with `+0` first. Only a match leads to comparing `0x66` (`0x118320d8`)
with `+8`. Either miss reloads and stores both halfwords.

| Result | Blocks | Effect before sample processing |
| --- | ---: | --- |
| Hit | 9 | No state writes by the calculator. Even `999/999` matches the supplied [boot sentinels](#executing-boot-af-and-rx-cut-initialization). The seeded `19/0` hit keeps its synthetic scale `−7.5` and clear gate. |
| Miss at zero frequency | 4 | Store zero scale at `+4` and zero gate at `+10`. Leave coefficients and histories alone, including on a slope-only change. |
| Miss at nonzero frequency | 18 | Store scale, clear `+24..+47`, rebuild both paths, then set the gate to 1. This includes slope-only changes and changes between codes with equal scales. |

On nonzero misses the tested scales match `50 × clamp(signed16(code), 14, 80)`.
Codes `13 → 14 → 15` give `700 → 700 → 750`; `79 → 80 → 81` give
`3950 → 4000 → 4000`. The synthetic `0x7fff → 0x8000` switches from
4000 to 700, and `0xffff` also gives 700. These are internal floats,
not measured frequencies or menu bounds.

**Processing precedes bypass.** Ten slope-zero blocks add the two input
products, then add the previous output times `+20`. The runner rereads
each result and saves input/output at `+24/+28`. For slopes 1, `0x0100`
and 999 the other 21 blocks call `dsp_biquad_iir_section` (`0x11811aa8`)
twice. The two sections use numerator triples at `+48/+60`, denominator
pairs at `+72/+80` and history pairs at `+24/+32`. The first writes a
stack buffer that the second reads. Each second history store follows
its section's return. Both paths carry history from an impulse into a
silent cache hit. All seven clear-gate blocks copy the input to the
destination **after** writing 48 filtered samples, without undoing the
history writes.

**Linked arithmetic.** Round each operation to binary32. With
`a = scale × π`, the direct gain is `2a × (1 / (24000 + 2a))`. The
[RTS tangent](#executing-rts-tangent) of `a / 12000` gives `t`. The
numerator triples are `(u, u, 0)` and `(v, 2v, v)` with `u = t / (1 + t)`
and `v = 2t² / (2 × ((1 + t) + t²))`. Each rebuild makes seven direct
[software divisions](#executing-software-division) plus one inside tangent.
The nested divider returns via `0x118141cc` ten times and `0x11814184`
eight times. Code 59 uses the former; 60 and 61 swap the operands and
negate the quotient on the latter path.

**Execution boundary.** The [probe](../tests/ghidra/C674xProbe.java)
supplies command slots, initial state, two register seeds and separate
A4 input and B4 output buffers. Their roles reverse for the second seed.
The calculator and math helpers run stock schedules on shared registers
and RAM across synthetic return edges; no math result is supplied. Both
restores run separately after five idle cycles. Decode lookahead into
the High-Cut initializer does not execute it. The [cataloged Node checker](../tools/dsp/rx-high-cut.ts)
compares ordered caller and section accesses, links, math operands and
results, guards and final state, not every math-internal access. It authenticates
the tangent terms before checking the blocks. The [offline tests](../tests/dsp/rx-high-cut.test.ts)
use synthetic terms that cannot satisfy the stock counts. No UART
dispatch, enclosing AF chain, continuous audio, physical response,
timing or hardware is demonstrated.

### Executing the shared FIR steps

**The 71-word AF delay line takes 36 products, not 71.** In the DSP 02-05
`cpu` checks, `dsp_fir_step` skips alternate delay words. `dsp_fir_step_mod`
uses every word. Both take a descriptor pointer in A4 and a binary32 sample
in B4, then return the binary32 sum in A4. The [probe](../tests/ghidra/C674xProbe.java)
runs the stock packet schedules from each entry through return.

The descriptor holds the delay pointer, coefficient pointer, delay length
`N` and next write index `i`, in that order. Both steps store `i + 1`
**before** storing the sample at the old `i`. They reread the length and
incremented index. Let `j` be the next index after wrapping. Starting at
`j` (oldest), the two loops together visit these slots:

| Entry | How `j` is stored | Delay slot for coefficient `k` | Private table trial |
| --- | --- | --- | --- |
| `dsp_fir_step` (`0x11814b50`) | Second store only at wrap, setting zero | `(j + 2k) mod N` | 71 words, 36 coefficients at `0x11831150` |
| `dsp_fir_step_mod` (`0x11814c10`) | Always store the remainder, even when unchanged | `(j + k) mod N` | 91 words, 91 coefficients at `0x1182c350` |

For example, with five words and `j = 4`, the stride-two order is **4, 1, 3**,
not 4, 0, 2. Both steps end with the new sample. On crossing the end of
the line they reload both pointers but continue the coefficient sequence
and running sum. A zero `j` needs only the first loop. Each product rounds
to binary32 before addition; each addition rounds again. The [synthetic controls](../tests/dsp/fir-steps.json)
include an impulse, mixed history and cancellations that distinguish a fused
multiply-add, reverse summation and rounding only at the end. The [Node test](../tests/dsp/fir-steps.test.ts)
uses a chronological queue instead of circular addresses.

**Signed remainder.** The full step keeps its outer return in A8. The real
`c6xabi_remi` (`0x11816a00`) receives `i + 1` in A4 and `N` in B4. It
returns in A4 to `0x11814c32` via B3. Five idle cycles with that same
address precede helper entry. In separate signed controls `−17` divided
by either `5` or `−5` leaves `−2`; `17` leaves `2`. No zero divisor or
signed division overflow is tested.

Across two register seeds the [model](../tools/dsp_fir_model.py) checks
68 steps (34 linked remainder calls) and 18 direct remainders. It compares
ordered accesses, links, results, stack and guarded buffers after each call.
The short runs carry the actual line and index across wrap. The longer lines
use private `.cinit` tables with supplied descriptors and samples. These isolated
controls do not run callers or measure hardware. A [separate APF check](#executing-one-cw-apf-sample)
runs the sample step with short synthetic filters.

### From 32 TX samples to four

The first part of `dsp_tx_baseband_run` (`0x1180b8b0`) filters **all 32 inputs**
before selecting **outputs 0, 8, 16 and 24**. It puts the same four floats
in two adjacent blocks. That explains the block size at the
[passband call](#executing-the-four-sample-tx-passband-cascade), but not
the physical sample rate or which input the interrupt handler supplies.

1. Each call to `dsp_dc_blocker_step` (`0x11811a70`) saves the current input
   and output at `0x11832228` and `0x1183222c`. It adds `0.999 * previous_output`
   to the input **before** subtracting the previous input. The constant
   and every intermediate round to binary32. The [resampler reset](#executing-tx-passband-setup-and-the-shared-af-resets)
   clears this pair in addition to the two FIR delay lines.
2. Four calls to `dsp_biquad_iir_section` alternate two 128-byte buffers
   at offsets 8 and 136 from the adjusted stack pointer (entry SP minus
   384). The first 32-byte history at `0x118310b0` holds four pairs of
   saved words. Coefficients come from the shared tables at `0x11833268`
   and `0x11833298`. Each section uses the [same arithmetic](#executing-the-four-sample-tx-passband-cascade)
   as the passband, but computes its saved pair **only after sample 31**.
   Splitting it into eight four-sample calls can change the low bits.
3. The caller makes the two four-sample copies at offsets 264 and 280.
   Supplied DSP modes 0, 1 and 5 pass the first to `0x1180a544`. Modes
   2, 3, 4, 6, 7, 8 and 9 pass the second to `0x1180a3ac`. All ten then
   pass the **first** to EQ, passband and DVS in order. Only code 6 adds
   the [pre-emphasis call](#executing-tx-fm-pre-emphasis-and-ctcss) on
   that first block. Calling the passband runner does not imply
   filtering: [code 6 bypasses its cascade](#executing-tx-passband-selection-per-block).

The [probe](../tests/ghidra/C674xProbe.java) supplies an impulse with
zero history and a varied block with nonzero history for each mode. The
[model](../tools/dsp_baseband_model.py) checks the DC output, all four
section outputs, final histories and both copies bit for bit. The probe
checks all six section arguments and the write footprint. It records
target, A4 and return link for the processor and later calls, **returning
immediately** from those helpers. It stops before `0x1180ba60`, after the
five pending call cycles and return in mode 6. Neither the helper bodies
nor the rest of the interrupt run in this check.

### Executing TX FM pre-emphasis and CTCSS

**The mixer sits between two filters, not after both.** The DSP `02-05`
[baseband check](#from-32-tx-samples-to-four) still returns immediately
from `dsp_fm_tx_preemph_run` (`0x11812058`). A separate `cpu` check starts
there with four supplied floats at the mode 6 call address (A4 =
`0x11835ca8`, B15 = `0x11835ba0`, B3 = `0x1180ba60`). All three calls
use those **same four words in place**. Redirecting A4 to `0x11835cb8`
in a control moves all three operations to that block instead. The other
block stays untouched.

| Call | Return link | Numerator / denominator | History |
| --- | --- | --- | --- |
| First [biquad](#executing-the-four-sample-tx-passband-cascade) `0x11811aa8` | `0x1181208e` | `0x118331c8` / `0x118331d8` | `0x11833208` |
| `dsp_fm_tx_ctcss_gen` `0x11816014` | `0x11812094` | — | `0x11833410` |
| Second biquad `0x11811aa8` | `0x118120c0` | `0x118331e8` / `0x118331f8` | `0x11833210` |

**Selector and gate.** The generator reads the `0x57` halfword at
`0x118320ba` and compares it with the cached selector at `0x11833412`.
A match uses the saved gate at `0x11833410` without a table read. Seeding
selector 3 with gate 0 skips mixing; seeding selector 0 with gate 1
mixes using the supplied phase and step. Both biquads run in either case.

A miss rereads the command and writes the cache. Changing to zero clears
the gate but leaves the phase (`0x11833414`) and step (`0x11833418`)
intact. For each tested change to `s` from 1 through 50, the generator
reads one float at `0x1181e894 + 4 × (s − 1)`, zeros phase, writes the
float times a scale equivalent to `f32(f32(2π) / 12000)` as the step,
then sets the gate to 1. This is not the same scale as rounding `2π / 12000`
once. The sweep checks these inputs, not which selectors MAIN can send.

Selector 50 reads `0x1181e958`, the first word of the eight bytes before
the [RX bin table](#executing-ctcss-initialization-and-detection). The
RX detector trials read neither word. The four bytes at `0x1181e95c`
remain unused in both checks.

**Two stores per active sample.** Each iteration reloads the step and
calls the [cosine step](#executing-the-shared-nco-steps-and-fast-trigonometry)
(`0x118148b0`, link `0x118160cc`). Only after it returns does the mixer
read the first filter's sample `x`. It writes `x + (0.005 × cosine)` using
the **advanced** phase, then overwrites the same word with `0.9 × sum`.
Constants, products and sums round to binary32. A closed gate skips both
stores and the oscillator. Neither filter history resets on selector
changes; each section's second history store follows its return.

The [probe](../tests/ghidra/C674xProbe.java) and [TypeScript checker](../tools/dsp/tx-fm-subtone.ts)
check ordered accesses, links, results and guarded memory across 62 blocks,
124 biquad calls and 224 cosine steps with fast cosine. The trials include
silence, signed samples, clear and seeded histories, a held quarter-turn
step across wrap and the independent gate and pointer controls. The real
sections run with the caller. Separate stock schedules for the generator,
oscillator and register restore share the same state; return bridges
resume the caller only after the corresponding stock return. No math
result is supplied.

The [stock TX catalog](../data/dsp-reports.toml) requires `tx-fm-subtone`
beside the gain-math output (`args[37]`), with no new probe argument. It
expects 136,565 bytes and 62 stock blocks, with zero synthetic blocks.
The [runner](../tools/check_dsp_execution.py) reads the report once. Before
restricted TypeScript dispatch it matches the four `.cinit` payloads (12,
8, 12 and 8 bytes in address order) against independently decoded records,
and the 200 lookup bytes against the verified image. TypeScript checks the
combined prefix SHA-256 and predicts the full sample trace from those same
report bytes. Its exact synthetic prefix, with feedback, a unit delay and
a ramp, is counted separately and cannot satisfy the stock catalog.

The [offline controls](../tests/dsp/tx-fm-subtone.test.ts) pin the raw report
and its length-framed prefix and blocks. They reproduce and reject all 21
historical damaged payloads, including six traces regenerated with changed
tables. Separate [runner tests](../tests/test_dsp_report_catalog.py) use a
valid report to check rejection of missing, truncated and wrong external
tables or lookup bytes. These checks do not run the continuous baseband
path or [FM modulator](#executing-the-fm-transmit-modulator) `0x118120cc`,
or establish physical tone frequencies, sample rate or radio behavior.

### Executing TX speech processor setup and dispatch

The two entries do **not** choose a block based on mode. The
[baseband caller](#from-32-tx-samples-to-four) already made that choice.
With supplied mode and block pairs, neither wrapper reads the mode or
accesses any sample before the compression call or bypass (`cpu`).

| Entry | Caller modes | A4 at `0x1180a0c4` if active | Word at state +`0x18` |
| --- | --- | --- | --- |
| Main `0x1180a544` | 0, 1, 5 | First block `0x11835ca8`, also passed on to EQ, passband and DVS by the caller | Preserved |
| Copy `0x1180a3ac` | 2, 3, 4, 6–9 | Second block `0x11835cb8` | Cleared even on a hit or bypass |

**Initialization.** With dirty RAM at `0x11832b58`, `0x1180a044` sets the
cache to 999, clears the level and gate, sets the floats at `+0x18` and
`+0x1c` to one, and clears 24 of the 28 bytes at `0x11832b8c`. The final
word stays dirty. The initializer calls `0x11809e00` on that same state.
A supplied command of 999 therefore hits immediately, leaving the four
words at `+4` through `+0x10` untouched. Reinitializing with 37 and then
zero leaves the parameters from 37 in place but closes the gate.

**Update and both wrappers.** Each compares the signed halfword in slot
`0x56` (`0x118320b8`) with the unsigned cache at `+0`. A miss rereads the
command, stores all 16 bits in the cache and stores the effective level at
`+2`. Tested levels match `min(word & 0x7fff, 100)`. Thus 100 and 101 both
select 100 but changing between them still refreshes the parameters.
`0x8000` and `0x8001` select zero and one and miss even on repeat.

- A zero level on a miss clears the halfword at `+0x2c` without a table
  read or math calls. A nonzero level sets it to one after three calls.
  On a hit the wrappers read this gate instead: forcing zero bypasses a
  cached 37, while 2 or `0x8000` sends a cached zero to compression.
- On the active refresh path the `pow10f` input is `level × 0.12 × 0.05`
  with binary32 rounding at each multiply. The two division calls take
  `1 / power` and `1 / (2 × table[level])`; the halfword table starts at
  `0x11832ba8`. The [probe](../tests/ghidra/C674xProbe.java) checks links
  and operands **before** supplying distinct results (2, 3, 4 or 8, 9, 10).
  The first goes to `+4`, the second to `+8`, the third to both `+0xc` and
  `+0x10`. The refresh also stores 0.106 at `+0x24`.
- At compression after a refresh, B4 and B6 point to `+0x24` and `+0x10`.
  On a hit, B4 points to `+0x2c` (main) or `+0` (copy), and B6 retains its
  entry value. These are register observations, not evidence the callee
  consumes them.

The [restricted TypeScript checker](../tools/dsp/tx-processor.ts) checks
ordered accesses, widths, guarded state, call records and both synthetic blocks.
Two seeds give 6 initializations, 56 standalone updates and 124 wrapper
windows (92 compression entries, 32 bypasses). The initializer and updater
use separate schedules with a checked return. Wrappers stop before issuing
compression or the restore helper; only processor RAM carries between
entries. This does not run the math helpers, compression, EQ or a continuous
audio path, or measure sound or RF output.

The TX shard [runner](../tools/check_dsp_execution.py) reads the 51,556-byte
`tx-processor` file once and prefixes the exact 202-byte gain table at
`.cinit` destination `0x11832ba8` from the
[verified DSP 02-05 image](../data/stock-2022-12.toml) before mandatory
TypeScript dispatch. The [catalog](../data/dsp-reports.toml) requires 186
stock records in the 51,758-byte frame. TypeScript checks the table's pinned
SHA-256 and reports records checked with the
[public synthetic table](../tests/dsp/tx-processor.test.ts) separately, so
they cannot satisfy the stock counts.

### Executing four-sample TX compression

**The compressor changes only the block in A4, and the output lags the
input by six samples.** At `0x1180a0c4` an impulse in the first position
reappears in the third position of the next block (`cpu`). With the
[main entry conditions](#executing-tx-speech-processor-setup-and-dispatch)
this changes the block the caller later passes to EQ. With the copy entry
conditions it changes the second block instead. Neither case reads or
writes the other block.

**Where the delay lives.** The halfword at `0x11832b58 + 0x2e` indexes
**seven** floats starting at `+0x30` (`0x11832b88`). The first is in the
mapped state, not in the adjacent history range. Only the first six words
of `0x11832b8c` participate; the dirty word at `0x11832ba4` stays untouched.
For each of the four input floats:

1. Multiply by `+4` and replace the indexed float. Starting at the next
   slot, sum seven squares in ring order, ending with the new value.
   The next slot becomes the new index and supplies the delayed sample.
2. Multiply the sum by the binary32 reciprocal of seven, take the
   [square root](#executing-the-shared-gain-square-root) and multiply by
   2.4. Store this level at `+0x14`. The target at `+0x20` is one unless
   the level **exceeds** `+0x24`, in which case it is threshold / level.
   With seven values of 0.25 the level rounds to 0.6. Of three thresholds
   one float below, equal to and one float above that level, only the
   first calls the divider.
3. If the target is below the gain at `+0x18`, adopt the target and set
   the recovery step at `+0x10` to `(1 − target) × [+0xc]`. Otherwise add
   the existing step and cap at **one**, not at the target. Even equality
   can therefore produce an increase. Multiply the delayed sample by this
   new gain and write it in place. Lower `+0x1c` only on a new minimum.
   This is the [COMP meter's gain input](#executing-the-two-meter-polls),
   not its held reply.

**The copy reset matters.** At the equal threshold, with step 1/8, an
incoming gain of one leaves all four main outputs at 0.25. Starting the
copy with `+0x18` cleared instead gives 1/32, 2/32, 3/32 and 4/32. The
[TypeScript checker](../tools/dsp/tx-compression.ts) checks binary32
rounding, ordered accesses, call operands and results, guarded state and
both blocks. For each of two register seeds and each block, seven windows
carry state through silence, an impulse, varied inputs and recovery;
the three threshold windows start independently. Only the copy gain is
cleared again at each copy boundary.

**Linked math.** In 40 windows the [probe](../tests/ghidra/C674xProbe.java)
runs 160 roots and 84 calls to `c6xabi_divf` (`0x11816fe0`), not the
software helper at `0x11810660`. Separate schedules share registers and
RAM. Return stubs reconnect the caller only after checked helper returns
to `0x1180a234` and `0x1180a284`; the root retains its split at the
`frexpf` return. No math results are supplied. The model pins two further
root inputs (`0x3f1db6dc`, `0x3b3b3ee7`) one float below a host square
root rounded to binary32.

Another 96 direct divisions use finite signed inputs and nonzero divisors.
The results match a reciprocal rounded to binary32 with its low 15 fraction
bits cleared, two `r × (2 − divisor × r)` refinements and a multiply by
the numerator, rounding at each operation. Of 48 pairs per seed, 32 match
a once-rounded host quotient, 11 are one float farther from zero and five
one float nearer. This does not establish exceptional cases or silicon
rounding. These entries supply synthetic parameters and active cache-hit
conditions, not the wrappers, meter, EQ, a continuous chain or hardware.

The [TX report catalog](../data/dsp-reports.toml) requires the same
66,628-byte `tx-compression` report at the existing positional output.
The checker compares all 136 records and returns no separate counts.
The [offline TypeScript tests](../tests/dsp/tx-compression.test.ts) pin the
bytes and record boundaries of the former Python model's synthetic output.
Only the [shared Python division helpers](../tools/dsp_tx_compression_model.py)
remain, for linked APF and the software-division comparison tests. The
offline tests do not run the stock probe or radio hardware.

### Executing the shared gain square root

TX compression (`0x1180a0c4`) calls `c6xabi_sqrtf` at `0x1180a22c`.
The AGC output and update paths call the same routine at `0x11807808`
and `0x11807c84` (`stock-binary`). The [probe](#executing-the-command-table-initializer)
starts **at the math entries**, not those callers. The following `cpu`
results use 22 supplied finite binary32 magnitudes with both signs and two
register seeds. Each call starts with clean floating-point controls and
guarded stack and `c6xabi_errno` (`0x1182cfdc`) words.

| Entry | Direct calls | Observed A4 input → A4 result and side effects |
| --- | ---: | --- |
| `c6xabi_frexpf` `0x118166a0` | 88 | A normal input returns a signed fraction of magnitude `[0.5, 1)` and writes the biased exponent minus 126 as a signed word through B4. |
| `c6xabi_ldexpf` `0x11816100` | 1,056 | Adds the signed B4 power to the biased exponent. Overflow saturates at signed maximum finite and stores 2 to `errno`. |
| `c6xabi_sqrtf` `0x11814cc0` | 88 | The 38 positive normals call both helpers. Negative normals return +0 and store 1 to `errno`; neither helper runs. |

**The exponent boundaries matter.** For both zeros and the smallest and
largest subnormals of either sign, the splitter returns the input bits and
writes exponent zero. Scaling leaves those inputs unchanged. The root
returns +0 without helper calls or an error store. For normal inputs whose
adjusted biased exponent falls to zero or below, the scale trials return
signed zero down to −22 and +0 at −23 or below, without an error store.
For example, scaling the negative minimum normal by powers −23 and −24
returns −0 and +0 respectively.

**Linked calls.** The first schedule includes the splitter and stops on
its return to `0x11814d34`, with the signed exponent at the callee's SP+4.
The next starts there with the same register and RAM state and runs the
scaler through its return to `0x11814d80` and the root epilogue. No helper
result is supplied. The [model](../tools/dsp_gain_math_model.py) checks the
intermediate reciprocal-root estimate and power `−ceil(exponent / 2)` at
the scale call, both helper results, ordered accesses and final memory.
The [probe](../tests/ghidra/C674xProbe.java) checks the links, stack pointer
and saved register restoration.

**Rounding.** Against a host square root rounded to binary32, 17 of the 19
positive normals match exactly per seed. Inputs `0x3fd183ef` and `0x40671c00`
produce the next higher and next lower float respectively. The check pins
those one-ULP differences rather than allowing a tolerance everywhere.
These direct trials do not test nonfinite inputs, processor exceptions,
[division or compression](#executing-four-sample-tx-compression), or a live
gain or audio path.

### Executing the binary32 exponential helpers

The `tx` shard runs `c6xabi_expf` (`0x11815360`) and `c6xabi_pow10f`
(`0x118151ac`) directly on DSP `02-05` [stock](../data/stock-2022-12.toml)
with the pinned `cpkt.5` processor model (`cpu`). Each helper takes its own
74 bounded binary32 inputs in A4 under two register and stack seeds,
including signed zeros, tiny nonzero inputs and neighbors of reduction
half-bin boundaries. Both zeros return exactly one. Other checked results
are within two binary32 steps of independently rounded references for
`exp(x)` and `10^x`, respectively.

The tiny paths make no data accesses. Each reduced path reads three
coefficient words and two lookup doublewords in the order predicted by
its independently pinned reduction bin, then retires A4 in the final
return-delay cycle. The checks also pin the return link, saved registers,
floating-point controls and seeded sticky status, and require no memory
writes or changes to stack and `errno` guards.

The [TypeScript checkers](../tools/dsp/expf.ts) for `expf` and
[`pow10f`](../tools/dsp/pow10f.ts) authenticate each report's coefficient
and lookup windows before inspecting its trials. Each separate 32,368-byte
report must satisfy the [stock catalog](../data/dsp-reports.toml) with
148 stock calls and zero synthetic calls. Only the tiny and reduced
returns are checked: this is not evidence for the upper-limit numerical
return, the full input domain, live callers or radio hardware.

### Executing the unsigned high-half multiply

The `tx` shard runs `dsp_mulhi_u64` (`0x11814420`) directly on authenticated
[DSP `02-05` stock](../data/stock-2022-12.toml) with the `cpkt.7` processor
model (`cpu`). The tested unsigned 64-bit inputs enter in `A5:A4` and
`B5:B4`; at least one operand is below 2^63. The 14 pairs run with a drained
pipeline and two separately seeded stack, link and scratch layouts. The
high 64 bits of the product in `A5:A4` match an independent integer
reference on all 28 calls: 22 early and six direct-late.

The [checker](../tools/dsp/rts-mulhi.ts) verifies four ordered doubleword
stack accesses before transfer, including one route-specific reload. At
transfer the result and restored stack pointer are visible, but the final
store is still pending. The first modeled idle advance commits that store;
the second has no memory access. Final checks cover the external return
PC, preserved link, restored stack pointer, result and scratch guards. The
[stock catalog](../data/dsp-reports.toml) requires an 8,008-byte `rts-mulhi`
report with the exact call and route counts.

The map name describes this tested behavior, not an identified TI symbol.
No caller is inferred. These trials do not establish the full operand
domain, other access histories or entry states, or hardware timing.

### Executing the three-band TX equalizer

**All three bands update before any section runs.** In the
[baseband caller](#from-32-tx-samples-to-four), EQ follows the speech
processor call and precedes passband selection. The separate EQ check
starts at `0x118112c4` with the same first-block address (`0x11835ca8`)
and return link (`0x1180ba40`), but supplies the samples (`cpu`).

| Band | Slots: frequency, level, width | First halfword | 72-byte state | Section return |
| --- | --- | --- | --- | --- |
| 1 | `0x5c`, `0x5d`, `0x5e` | `0x118320c4` | `0x11832d60` | `0x11811338` |
| 2 | `0x5f`, `0x60`, `0x61` | `0x118320ca` | `0x11832da8` | `0x11811368` |
| 3 | `0x62`, `0x63`, `0x64` | `0x118320d0` | `0x11832df0` | `0x11811394` |

**Reset.** `0x118111c4` seeds all three records: 9999 in each halfword
cache (`+0`, `+2`, `+4`) and each float (`+8`, `+12`, `+16`), zero in
the halfword gate (`+20`). It calls `0x118110b0` for bands 1–3, then
clears 16 bytes per band at `+24`. Supplying nine 9999s hits immediately:
coefficients stay dirty even on reinitialization, but history clears.

**Update.** Each cache miss rereads the command and stores all 16 bits.
Frequency and width `0x8000` and `0xffff` miss even on repeat; signed
levels including −40 and −1 hit on repeat. These are probe inputs, not
claims about values MAIN sends.

- A changed nonzero frequency opens the gate and writes 100 times the
  unsigned word at `+8`. Changing only frequency to zero closes the gate
  without replacing that float, rebuilding coefficients or clearing history.
- A level or width change triggers setup even with the gate closed. Width
  zero gives 0.5 at `+16`; nonzero uses the unsigned value. A changed level
  first writes its signed value as a float at `+12`. Setup replaces this
  with gain from `0x118327d0`, indexed by 40 plus the signed cache. The
  trials include both ends of the 81-float table, not out-of-range lookup.

**Bounded coefficient setup.** `0x11810f60` runs with two division results
and one cosine result supplied. The [probe](../tests/ghidra/C674xProbe.java)
checks targets, links and binary32 operands **before** each return. The
first division takes `angle / (2 × width × min(1, gain))`, where `angle`
is frequency times 2π times 1/12000. The second takes `(1 − r) / (1 + r)`
for the first supplied result `r`. The call to `0x11813960` takes `angle`.
The [isolated cosine check](#executing-the-rts-cosine) identifies this
helper but does not change the EQ trial: distinct supplied results across
seeds test the writes at `+40` and `+56` without executing the math
helpers or predicting a filter response.

**Four samples in place.** The caller reads gates in band order, running
[the stock biquad](#executing-the-four-sample-tx-passband-cascade) on
each nonzero gate before checking the next. It passes the same block as
input and output, three numerator floats at `+40`, two feedback floats at
`+60` and the saved pair at `+24`. With band 2 disabled, band 3 receives
band 1's output and band 2 retains its history. Forcing gates to 0, 2 and
`0x8000` on cache hits instead runs bands 2 and 3. The forced 2 persists
when all nine commands go to zero: band 2 already had frequency zero, so
the level and width changes rebuild its coefficients without closing the
gate. The second block stays untouched.

The [restricted TypeScript checker](../tools/dsp/tx-eq.ts) checks ordered
data accesses outside the save frames, guards, intermediate outputs and saved words.
Two seeds cover 8 initializations and 24 block calls: 96 band updates,
36 coefficient setups and 52 sections. Nested updates, setup and register
restore use separate stock schedules on shared state with checked returns.
This is not a continuous audio path or a hardware test.

The TX shard runner reads the 53,758-byte `tx-eq` file once and prefixes
the exact 324-byte gain table from the verified image's `.cinit` record
at `0x118327d0` before mandatory TypeScript dispatch. The
[catalog](../data/dsp-reports.toml) requires 32 stock records in the
54,082-byte frame. TypeScript verifies the stock table by its pinned
SHA-256; the [public synthetic table](../tests/dsp/tx-eq.test.ts) can only
satisfy synthetic counts.

### Executing TX passband selection per block

Setup and per-block selection are different. The [probe](../tests/ghidra/C674xProbe.java)
runs `dsp_tx_passband_run` (`0x118132cc`) from the live state left by
[setup](#executing-tx-passband-setup-and-the-shared-af-resets). It checks
the call to `dsp_tx_passband_apply` (`0x11813200`) before returning
immediately from that target. It does not supply audio or run the biquads.

| TX mode (`0x51`) | Reads `0x55`? | Per-block action |
| --- | --- | --- |
| 0, 1, 5 | Yes | Compare the selector with the cache. Reuse the active filter on a match. |
| 2, 3, 4, 7, 8, 9 | No | Reload filter **6** (four sections), even on a repeated mode. |
| 6 | No | Return without calling the passband cascade. |

Every call checks the previous mode's slot. A **mode change** writes the
new mode and clears the full 128-byte history, even on entry to mode 6.
It uses 999 for the comparison, not the incoming slot's saved value. This
is a local comparison value: it does not write 999 into the incoming slot.
A selector-only change does not clear history in the caller.

In modes 0, 1 and 5, a mismatch stores the **raw selector** and selects
filter 3 for tested values above 6. Setup instead caches the selected
filter index. Repeating 7 or 32767 hits the per-block cache. Repeating
32768 or 65535 reloads the filter: the slot is read unsigned but the
command word is compared as signed. Forcing selector 999 on a mode change
can reuse the outgoing filter for one call. These are probe controls,
not claims about what MAIN sends.

For each of two register seeds the probe executes ten setup calls and
410 runner calls. Each starting mode visits and returns from every mode,
then exercises selector changes. Of the 410 calls, 369 reach the apply
helper. The probe checks its section count, both coefficient pointers,
history address and matching input/output pointers, plus the caller's
ordered memory accesses and return. The mode table describes this routine
when called, not whether the full TX chain calls it for every block or
how the radio sounds.

The `io` shard separately requires the [cataloged](../data/dsp-reports.toml)
`runs` report (441,758 bytes, 840 records). The [restricted TypeScript
checker](../tools/dsp/passband.ts) validates setup and dispatch records
from one bounded read. The [offline tests](../tests/dsp/passband.test.ts)
pin the report bytes and boundaries and preserve the retired Python
checker's rejection cases.

### Executing the four-sample TX passband cascade

One call to `dsp_tx_passband_apply` (`0x11813200`) filters **four floats**,
not the 32 staged by the [INT5 input window](#executing-the-int5-key-and-if-input-window).
This [check](../tests/ghidra/C674xProbe.java) starts at apply, separately
from the caller check above. Each call to `dsp_biquad_iir_section`
(`0x11811aa8`) takes four inputs and writes four outputs. Successive
sections swap two 16-byte scratch buffers at entry SP minus 88 and 72.
The numerator pointer advances by three floats, the denominator pointer
by two and the history pointer by two. Starting at `0x11831580`, the
largest tested cascade updates **88 of the 128 bytes** cleared at setup.

The [independent model](../tools/dsp_cascade_model.py) rounds each product,
sum and difference to binary32. The order matters. With inputs `x`,
outputs `y`, numerator `b0, b1, b2`, denominator `a1, a2` and saved words
`s0, s1`, the first output adds `s0` to `b0*x0`. The second adds `s1` to
`b0*x1` **before** adding `b1*x0` and subtracting `a1*y0`. The next two
outputs subtract the older feedback term (`a2`) first. The first saved
word for the next call instead subtracts the newer term (`a1`) first.
A sample-at-a-time recurrence with the same real-number transfer function
can give different low bits.

The probe loads all seven filters from the private image, checks each
record's size and destination, and starts each filter with zero history.
Filters 5 and 6 have distinct addresses but **identical coefficient bytes**.
An extra one-section control starts with nonzero state. Each case runs an
impulse block and three varied blocks without clearing history between
calls. One register seed uses matching input and output pointers, the
other separate buffers. Across 64 calls, **256 output floats and 864 saved
history floats** match bit for bit. The probe also checks every section's
six arguments, the complete write footprint and the return.

As for the AF reset, the last call links to the next routine's address
(`0x118132cc`). The probe counts five idle cycles there, then switches to
the stock restore schedule before the temporary loop can execute. It does
not run the caller as part of this check, establish the upstream sample
rate, or measure the radio's frequency response.

### Following UART writes into the TX passband

A selector change can affect more than the current block. The [probe](../tests/ghidra/C674xProbe.java)
connects the stock command task, setup, per-block caller and cascade
on shared RAM. It feeds the receive ring directly after running the command table
and ring initializers. A version request opens the link. Writes select mode 0 and
filter 4 before setup. Each block supplies the same four-sample impulse.

| Block (one-based) | Bytes supplied before the block | Result |
| --- | --- | --- |
| 1–3 | None, then the opcode `0x55`, then the low byte 0 | Filter 4 keeps all 11 sections running through the partial write. |
| 4–5 | High byte 0, then a complete `0x52` write | Filter 0 updates only the first eight sections. The last three pairs remain exactly as they were after block 3. |
| 6 | Selector 4 | Filter 4 resumes using the three saved pairs as well as the eight just updated by filter 0. |
| 7 | Mode 1 | The mode change clears history. Filter 4 now produces the same output and state as block 1. |
| 8 | Mode 7 and selector 3 | The caller runs filter 6. |
| 9–10 | Mode 6, then selector 2 | Both blocks pass through without calling apply. All history bytes stay zero after the mode change. |
| 11 | Mode 5 | The caller now applies filter 2. |

Two runs differ only in the `0x52` payload: the startup value `0x0032`
versus synthetic `0xab57`. Both bytes are stored in each run. All 88 output
floats and all 128 history bytes after each block match the [model](../tools/dsp_cascade_model.py)
in both runs. This does not rule out other consumers of the slot.

The caller schedule pauses at the apply entry. The stock cascade and
restore run with the caller's live stack and link, then the temporary
return in the caller schedule resumes at the checked link. No interrupt
arrival, actual MAIN timing or full TX path is simulated here. The mode
and selector sequence is a probe input, not a capture from a radio.

### Executing the INT5 key and IF input window

The [probe](../tests/ghidra/C674xProbe.java) resumes the INT5 investigation
**after** the call to `dsp_tx_rx_switch_check`. This is a separate window,
not a continuation of the [descriptor check](#executing-audio-dma-setup-and-the-int5-prefix).
It starts at `0x11803d24` with the GPIO base in A13, supplied DMA and staging
pointers, and a previous key level. It stops before `0x11803f80`, after the
channel 0 progress update and TX-active read. The closing branch is never
executed. Neither the mode switch nor the later audio dispatch runs here.

**Edges and held levels do different things.** INT5 reads bit 9 of
`IN_DATA01`, compares it with the halfword at `0x11825c8a` and stores the
bit at both `0x11825c88` and `0x11825c8a`. A falling edge clears `0x11825c90`
and calls the [key-down helper](#executing-cw-key-transitions). A rising
edge calls key-up. Holding the level calls neither. But **every low block**
reloads `0x11825c9e` with 480, even without an edge. The loop spends 32 of
those samples immediately, leaving 448.

With live state across two low blocks and 16 high blocks, there is one
attack and one release. The first 14 high blocks still write zeros and
make no DMA sample reads. The **15th high block** reads all 32 samples.
This counts calls in the supplied sequence, not time on a radio.

**Which samples?** The supplied halfword at `0x11825c98` selects a
128-byte offset per block from each staging base. For each muted sample
INT5 writes a zero and decrements the mute halfword. Otherwise it reads
the first signed word of the pair at `RX + 8*i`, converts to single
precision, multiplies by about `1.19203719e-7` and clips to ±0.99. The
other word is deliberately uninitialized. The output is 32 consecutive
floats. The channel 0 progress count advances even on silent blocks;
100 advances to zero.

The [restricted TypeScript checker](../tools/dsp/audio-input.ts) checks the
width, value and order of all memory accesses. Alongside the 18-block sequence
it checks both banks, all 12 block indices, and mute counts 0, 1, 31, 32, 33 and 65535:
**162 blocks per register seed**. These are non-overlapping buffers with
synthetic input words. No physical key input, real DMA, automatic bank
switching or end-to-end CW waveform is implied. The `io` shard reads the
216,772-byte `blocks` report once and requires all 324 records.

### Executing the INT5 TX input and fade

**The two words in a DMA frame have separate mute controls.** The
[probe](../tests/ghidra/C674xProbe.java) starts again at `0x11803d24`
and follows the branch after IF staging. With TX inactive it stops at
`0x11803fa0` without touching the second slot. With TX active it writes
bit 27 to GPIO `CLR_DATA67` (`0x01e26094`), then reads all 32 second words
at `RX + 8*i + 4`, even when the countdown muted the first slot. It reads
frames 1, 0, 3, 2 and so on, but stores floats in frame order starting
at `0x11825ea0`. Scaling and clipping match the first slot.

The TX [switch](#executing-the-txrx-switch-check) sets a separate hold
at `0x11825c90`. With that halfword set to 1, INT5 zeroes the block it
just unpacked with 16 doubleword writes. It does not read the fade gain
or index. A **falling GP0[9] edge** releases this hold and reloads the
first-slot mute in the same block.

The fade uses the [CW curve](#executing-the-cw-envelope) but not the CW
interpolator. It multiplies each sample by the **previous** gain before
loading the next table entry. Starting with zero gain (`0x11825c8c`) and
index (`0x11825c92`), the first two multipliers are zero. Three blocks
leave index 96 and the gain from entry 95. Sample 97 still uses that
gain, then loads unity from entry 96 and advances the index to 97. The
remaining 31 floats and the next block need no multiplication. In the
supplied sequence, a rising key edge on the second fade block does not
restart or reverse this fade.

Only **after** the fade does INT5 read mode `0x51`. The four consecutive
128-byte buffers have distinct roles at these calls:

| DSP code | Action | A4, B4, A6 at the call |
| --- | --- | --- |
| 0, 1, 4, 5, 6, 9 | Call [TX baseband](#from-32-tx-samples-to-four) | `0x11825ea0`, `0x11825f20`, `0x11825fa0` |
| 2, 3, 7, 8 | Skip baseband and zero the middle two buffers in alternating doublewords | No baseband call |
| All ten | Call the [modulator](#executing-tx-modulator-dispatch) | `0x11825f20`, `0x11825fa0`, `0x11826020` |

The [restricted TypeScript checker](../tools/dsp/tx-input.ts) checks every
ordered data access, call target, register triple and link. Per seed: 40 TX combinations
(ten codes, two hold values, two supplied banks), two RX controls and
two six-block sequences with shared state (codes 0 and 7). The latter
start held, take the falling edge, then stay high for four blocks.
Both seeds use synthetic input and the stock curve. The key helpers run;
baseband and modulation return immediately in the disposable import. The
probe stops before the CW envelope call at `0x118042e0`. Neither closing
branch nor the RX decoder lookahead through `0x11803fd3` runs. This does
not identify the physical input, measure timing or produce an RF waveform.

The `tx` shard reads the raw 181,160-byte `tx-input` report once. Before
TypeScript dispatch, the runner requires the 396-byte `.cinit` prefix to
match the original bytes from a separate lookup of destination `0x11831aa0`
in the verified image. It then prefixes those bytes in memory without
changing the report. TypeScript reuses the
[CW ramp fingerprint](#executing-the-cw-envelope), and the
[catalog](../data/dsp-reports.toml) requires all 108 blocks to be checked
with that stock curve. The runner does not replay stock records in Python.
An [offline comparison](../tests/test_dsp_tx_audio_parity.py) checks the
public Python and TypeScript models against each other using a synthetic
linear ramp that cannot satisfy the stock counts.

### Executing INT5 output and the frame handoff

**INT5 fills the second word of each transmit frame first.** The
[probe](../tests/ghidra/C674xProbe.java) enters at `0x118042e4`, after
the CW envelope call. It supplies post-envelope samples and the earlier
register context. This is not a continuation of the [TX input
window](#executing-the-int5-tx-input-and-fade). TX below means McASP0
output, not the radio's transmit flag.

| Word in each of 32 frames | Source | Conversion to a 32-bit word |
| --- | --- | --- |
| `TX + 8*i + 4` | Float at `0x11826020 + 4*i` | Multiply by gain `0x11835d74`, then by 8,388,607. Round each product to binary32 and truncate toward zero. |
| `TX + 8*i` normally | Float at the staging cursor `0x11835d6c` plus `4*i` | Multiply by 8,388,607, round to binary32 and truncate. No gain factor. |
| `TX + 8*i` with scope active and key level high | Signed halfword at `0x11832a26` | Shift left eight bits and repeat in all 32 frames. No staging reads. |

The stock scope helper (`0x1180e0a0`) zeroes a stack halfword before
reading `0x118329d2`. With a supplied `0x8000` flag, it copies the sample
there even if the saved GP0[9] level (`0x11825c88`) is low. **Only the
high level selects that sample.** With a zero scope flag INT5 does not
read the key level here. The tests use positive and negative scope
samples, gains 0, 1 and approximately 3.1623, and non-overlapping
staging and DMA buffers. Some products exceed the signed 24-bit range;
the checks cover RAM words, not what reaches a codec.

**Two different bank changes.** The probe alternates the supplied DMA
pointer every block. INT5 itself advances the staging index at
`0x11825c98`. After index 11 it resets the index, toggles `0x11825c9a`
and publishes one pair of ready pointers. The other pair becomes the
new active bases **and** cursors. Last it writes 1 to `0x11825c9c`,
even when no task has cleared the previous ready flag.

| New selector | Ready RX / TX (`0x11835d64` / `0x11835d70`) | Next active RX / TX |
| --- | --- | --- |
| 0 | `0x118264a0` / `0x11827ca0` | `0x11826aa0` / `0x118282a0` |
| 1 | `0x11826aa0` / `0x118282a0` | `0x118264a0` / `0x11827ca0` |

### Executing the RX frame handoff

**The task clears the flag before it knows whether it will demodulate.**
With `0x11825c9c` set to zero, `dsp_main_process_task` (`0x11804a84`)
reads that halfword and returns through the stock restore helper. Apart
from the stack there are no other data accesses. With 1, 2 or `0x8000`
it writes `0x20000` to GPIO SET (`0x01e26018`), stores zero to the flag,
then calls `dsp_scope_is_active` (`0x1180e08c`). This is a supplied frame,
not a timed continuation of [INT5](#executing-int5-output-and-the-frame-handoff)
or the [startup loop](#executing-the-startup-interrupt-window).

| Supplied controls | First decision in the stock task |
| --- | --- |
| Scope flag `0x118329d2` = 1 or `0x8000` | The helper returns that value. The task reaches `0x11804c88` without reading the TX flag. |
| Scope off, TX flag `0x11825c86` = 1 or `0x8000`, saved key `0x11825c88` = 0 | Reaches `dsp_dvs_is_active` (`0x1180af30`) without entering demod. With TX and key both 1 the probe stops instead at `0x11804bf4`. |
| Scope off, RX, scope state halfword `0x11832a34` = 1 or `0x8000` | Reads the published RX pointer between two reads of that halfword. Stops at `0x11804b20` before buffer work. |
| Scope off, RX, same halfword zero | Passes the word from `0x11835d64` (`0x118264a0` or `0x11826aa0`) in A4 and `0x118270a0` in B4 to `dsp_rx_demod_run` (`0x11813460`). |

**The cache is updated even on a hit.** The isolated initializer
`0x11813440` stores 1 to dirty (`0x11835eca`), then `0x00ff` to last
mode (`0x11835ec8`). A fresh task entry with that RAM and mode 5 selects
AM setup. In the demod prefix the halfword reads are mode (`0x31`,
`0x1183206e`), last mode and dirty. It stores the current mode and then
`dirty | (mode != last)`. Thus a matching mode with dirty 2 still selects
setup, and a mismatch with `0x8000` stores `0x8001`, not 1. The check
stops before any later change to dirty.

| Mode | Nonzero result | Zero result |
| --- | --- | --- |
| 5 / 6 | AM / FM init at `0x11815600` / `0x118101a0` | AM / FM run at `0x1181562c` / `0x11810270` |
| 0, 3, 4 / 7 | SSB init `0x11815760`, A4 = 1 | Skips init, reaches `0x11813636` / `0x1181356e` |
| 1, 8, 9 / 2 | SSB init, A4 = 0 | Skips init, reaches `0x1181352e` / `0x11813676` |
| 10, `0x0105`, `0xffff` (controls) | SSB init, A4 = 0 | Skips init, reaches `0x118134ee` |

The [stock RX catalog](../data/dsp-reports.toml) requires an exact 69,304-byte
`rx-frames` report from the [probe](../tests/ghidra/C674xProbe.java). The
[TypeScript checker](../tools/dsp/rx-frame.ts) checks ordered accesses,
widths, links and stack state in four initializer windows and 256 task
entries (two register seeds, paired `0x52` values). The
[offline tests](../tests/dsp/rx-frame.test.ts) pin the synthetic report bytes
and record boundaries verified against the former standalone Python checker.
The [Python frame helpers](../tools/dsp_rx_frame_model.py) still support linked
checks, including demod setup and SSB quadrature. At 224 demod entries a
separate schedule starts on the same state after the five call delay cycles,
with B3 = `0x11804b16`.
On a skipped SSB init that link distinguishes the continuation from idle
cycles labeled with the same PC. The probe never issues a temporary
graph-closing branch or dispatch stub. It stops before mode-specific bodies,
DVS or AF processing. No sample result, peripheral response or interrupt
timing is inferred.

Changing `0x31` from 5 to `0x0105` with last mode 5 and dirty zero changes
both the cache decision and target. In contrast, replacing `0x0032` with
`0xab57` at [slot `0x52`](#what-reads-slot-0x52) changes none of the checked
accesses or decisions. Neither byte was read or written in these windows;
this says nothing about the paths beyond the stops.

### Executing RX demodulator setup

**Setup does not clear the dirty flag.** In 64 more entries through the
[frame gate](#executing-the-rx-frame-handoff), the supplied mode differs
from the cache by one bit and dirty starts at `0x8000`. The dispatcher
stores `0x8001`. That value survives the initializer and is still present
at each stop below. A later clear is outside the check.

| Mode | Initializer | Return link (B3) | Stop before sample processing |
| --- | --- | --- | --- |
| 5 | AM `0x11815600` | `0x118135f0` | `0x1181562c`, B3 = `0x118135f8` |
| 6 | FM `0x118101a0` | `0x118135ac` | `0x11810270`, B3 = `0x118135b4` |
| 0, 3, 4 / 7 | SSB `0x11815760`, A4 = 1 | `0x11813636` / `0x1181356e` | At that return, before the caller reads samples |
| 1, 8, 9 / 2 / 10 (control) | SSB, A4 = 0 | `0x1181352e` / `0x11813676` / `0x118134ee` | At that return |

**AM:** Only the doubleword at `0x118333b8 + 16` has cleared when the
caller resumes. Three pending stores then clear the doubleword at +0,
the halfword at `0x11835e6e` and the doubleword at +8. Running the
initializer alone with two idle advances gives the same four stores.

**FM:** All 208 bytes at `0x11832600` clear, through the doubleword at
`0x118326c8`. But the delay index store at `0x11835e20` is only **two
bytes**. The next halfword retains its input. The first two stores clear
previous Q and DC (`0x11835e28`, `0x11835e30`); previous I (`0x11835e24`)
gets binary32 1.0 after the first two history doublewords. With eight
doublewords left to clear, setup reads the `0x43` halfword at `0x11832092`
and writes a binary32 scale to `0x11835e2c`: 2.4 for zero, 4.8 for 1,
2, `0x0100`, `0x8000` or `0xffff`. This checks stored values, not deviation.

**SSB:** Both caller polarities clear **60 of 64 bytes** at `0x11833168`:
seven consecutive doublewords, then a word at +56. Neither the last word
nor the phase halfword at `0x11835edc` is read or written. Isolated A4
inputs 0, 1, 2, `0x100`, `0x8000`, `0x10000`, `0x80000000` and `0xffffffff`
produce the same RAM accesses. There is no observable sideband choice or
argument width in this reset. The [sample check](#executing-ssb-receive-quadrature)
follows the phase beyond this return.

The [stock probe](../tests/ghidra/C674xProbe.java) keeps the dispatcher
and initializers in one schedule. Five FM and three SSB return-delay
cycles carry the adjacent sample PC, not a sample call. No graph-closing
stub issues. AM and FM reach their sample entries with A4 = `0x11826aa0`
and B4 = `0x118270a0`. The `rx` shard requires the
[restricted TypeScript checker](../tools/dsp/rx-demod.ts) to validate the
144,620-byte `rx-demod-setup` report from one bounded read. It checks
ordered accesses, links and guarded RAM before and after all 64 linked
and 40 isolated calls. Offline tests check the TypeScript-generated fixtures
against the [Python model](../tools/dsp_rx_demod_model.py).
Both register seeds start with nonzero histories.
Unlike `0x43`, changing [slot `0x52`](#what-reads-slot-0x52) from `0x0032`
to `0xab57` changes nothing checked; neither byte is accessed in these
windows. Setup alone does not test samples, timing or hardware behavior.

### Executing the AM receive envelope

**Each 384-word block produces 96 groups of four: one scaled DC-blocked
value, then three positive zeros.** These DSP 02-05 `cpu` windows start
at `dsp_rx_demod_am_run` (`0x1181562c`). They supply the mode-5 boundary
from [setup](#executing-rx-demodulator-setup): A4 = `0x11826aa0` (input),
B4 = `0x118270a0` (output), B3 = `0x118135f8` and B15 = `0x11835cd8`.
The input is **one stream of binary32 samples**, not adjacent I/Q pairs.

1. Each sample replaces one word in a four-word ring at `0x118333b8`.
   The halfword at `0x11835e6e` advances modulo four. There are 384 index
   stores and 385 reads, including a final read without another sample.
2. On wrap, for ring words `(a, b, c, d)` the power passed in A4 matches
   `c² + ((b − d) / 2)²`. The probe sees loads of `b`, `c` and `d`, not
   `a`. The squares do not distinguish opposite quadrature signs.
3. `dsp_fast_sqrtf` (`0x11816d60`) returns to `0x118156cc`. Its result
   goes to `dsp_dc_blocker_step` (`0x11811a70`, return `0x118156d4`),
   with B4 pointing to the previous envelope and output at `0x118333c8`.
   The new output is `(envelope + 0.999 × previous output) − previous
   envelope`, **adding before subtracting**. The first output word in
   each group is this value times `148.4`. Constants and arithmetic round
   to binary32. An impulse at input word 2 gives `148.4` rounded at word
   0 and a negative tail starting at word 4.

**This is not the [gain square root](#executing-the-shared-gain-square-root).**
The [AM model](../tools/dsp_rx_am_model.py) compares exact words, not a
permitted error band. For positive tested powers it starts with the
binary32 reciprocal square root truncated to eight fraction bits, then
refines `r` twice using `r × (1.5 − (x × r) × (r / 2))`, rounding each
operation, and returns the rounded `x × r`. Zero returns positive zero.
Against a separately rounded mathematical square root, the 480 calls per
seed and slot divide into 374 exact, 45 one representable value lower,
56 one higher and 5 two higher (254 distinct inputs including zero).
This is a match on these inputs, not an accuracy bound or a result for
negative, subnormal or nonfinite operands.

**History matters.** Silence, the impulse and a changing signed sequence
start with reset-equivalent zeros. The same sequence also runs with
nonzero history and index 3, so the first new sample completes a group
using two old words. A fifth block supplies different samples without
resetting the ring, index or DC pair. Two register seeds and two values
of [slot `0x52`](#what-reads-slot-0x52) (`0x0032`, `0xab57`) give 20
blocks. Neither slot byte is touched. The check includes all ordered
accesses, argument and result boundaries, guarded buffers and stack.

**Call boundaries:** The [probe](../tests/ghidra/C674xProbe.java) keeps
AM, the actual save, root and DC steps in one schedule. `c6xabi_push_rts`
(`0x11817380`) reserves 56 bytes. At its A3 continuation (`0x11815630`)
two doubleword stores are still pending. The completed frame holds B14,
A10–A15, B10–B13 and B2–B3. At `0x11817360` the probe stops before the
graph closer and executes the stock `c6xabi_pop_rts` in a separate
schedule on that state. It restores all 13 words, B15 and the caller's
B3 target. Two isolated restores also use independently poisoned registers
and guarded frames. Five delay cycles per call are not new entries. No
extra idle advances or substituted math calls are used. This is not a
continuous run from setup through the AF chain, or a timing or audio test.

### Executing the FM phase discriminator

**The FM caller passes the dot product as `y`, not `x`.** In the DSP
02-05 `cpu` window inside `dsp_rx_demod_fm_run` (`0x11810270`), let
`(p, q)` be the previous I/Q at `0x11835e24` and `0x11835e28`. For the
next pair `(I, Q)`, the call at `0x11810488` reaches `c6xabi_atan2f`
(`0x11814620`) with these binary32 operands:

| Register | Argument | Value (round products before combining) |
| --- | --- | --- |
| A4 | `y` | `p × I + q × Q` |
| B4 | `x` | `q × I − p × Q` |

For example, starting from `(1, 0)`, feed `(1/256, −1)` then `(1, 0)`.
Both calls have `y = 1/256`; `x` goes from +1 to −1, moving the angle
from near zero to near **+π**. Negating the first pair gives `y = −1/256`
and reverses the order: near **−π**, then near zero.
The [synthetic vectors](../tests/dsp/fm-phase.json) check all four
combinations. The [Node tests](../tests/dsp/fm-phase.test.ts) bound the
small angle by consecutive alternating sums and reflect it for negative
x. They check the same words against the TypeScript model, including the
call arguments and linked returns.

The caller updates **both** history words on every pair. If both operands
are zero, it skips the call and stores the held phase unchanged. Otherwise
A4 returns to `0x11810490` via B3. The caller subtracts the binary64
constant `1.57079632675` from the widened result, then rounds to binary32
at `0x11835e30`. This leaves about `4.38e-8` after a return of binary32
π/2, not zero. There is no rewrap in this window: a return
near −π gives a held value near −3π/2. Each output is that held value
times the supplied [setup scale](#executing-rx-demodulator-setup) at
`0x11835e2c` (2.4 or 4.8), rounded to binary32.

**The helper is not interchangeable with host `atan2`.** In the finite
controls, either sign of zero `y` returns **+0**, even for negative `x`.
With zero `x` and nonzero `y`, it returns π/2 with the sign of `y`. Only
zero `x` writes `errno` (`0x1182cfdc`): 1 at the origin, 0 otherwise.
The origin reaches the helper only in the isolated tests.

The stock `rx-fm-phase` report is checked by the
[TypeScript model](../tools/dsp/fm-phase.ts) in the RX group. For nonzero
inputs it checks the signed ratio and branch flag at `0x11814708`.
When `|y| > |x|` the ratio is based on `x/y`; the helper subtracts an odd
polynomial from signed π/2. Otherwise it uses `y/x` and adds signed π only
for negative `x`. The model keeps eight fraction bits in the reciprocal
estimate and applies two corrections, multiplying by the numerator before
the second. For
`(y, x) = (1/256, 9/16)` the ratio is one binary32 word below rounded
`1/144`. The polynomial uses the helper's eight coefficients and rounded
partial sums. At `(1/2, 1)` the result is one word **above** correctly
rounded `atan(1/2)`. The checks use exact words, not a tolerance.

**Boundary:** The [probe](../tests/ghidra/C674xProbe.java) runs 120
isolated calls (15 magnitude pairs, four sign choices, two register
seeds) and 24 four-pair windows (six histories/input sequences, both
scales and both seeds). The latter begin at `0x11810410` with separate
supplied I and Q arrays at B15 + 8 and + 24, supplied history, scale,
stack and output base/index. They execute **68 stock calls and 28 holds**
in the caller's schedule and stop before `0x11810500`, without issuing
the temporary graph closer. Ordered accesses, links, arguments, results,
terminal pointers and guarded RAM match exactly. The tested operands
are signed zeros or binary32 magnitudes from 1/256 to 1. This is not a
general IEEE or accuracy guarantee. The input filters, outer loop and
following AF stages do not run here. No continuous receive, deviation,
audio quality or hardware result follows.

### Executing FM AF and the CTCSS tap

**The tap sees the input before the AF filters. Tone zero does not skip
collection.** These DSP 02-05 `cpu` windows start at `dsp_fm_af_process`
(`0x11810510`) with A4 pointing to **48 supplied floats** at `0x118270a0`.
They do not continue the [discriminator window](#executing-the-fm-phase-discriminator).
The first sample call, at `0x11810520`, passes that same A4 to
`dsp_ctcss_tap_run` (`0x1180ffa0`, link `0x11810524`). On return the AF
cascade still reads the original input. Only its last section writes
back to that address.

**Three decisions are distinct.** The outer FM mode selection is not
part of this execution. Changing the supplied mode halfword from 6 to 5,
or slot `0x52` from `0x0032` to `0xab57`, leaves the matched tone-3,
gate-clear wrap unchanged. Neither halfword is accessed. Inside the tap:

1. Read the supplied `0x44` tone halfword (`0x11832094`) and the cache at `0x1182e566`.
   Tone 3 with cache 2 preserves the gate at `0x1182e568`, even if clear.
   With cache 1 or 50 it writes 2 and sets the gate. Tone zero writes 50
   and clears the gate **even when the cache already contains 50**.
2. Run four 48-word sections with numerator triples at `0x1182e4f0`,
   denominator pairs at `0x1182e520` and history pairs at `0x1182e540`.
   The first two destinations are `0x118359a8` and `0x11835a68`, then
   the same two again. From the fourth result take indices `i` where
   `(phase + i) mod 5 = 0`. The halfword phase at `0x1182e562` advances
   by 48 modulo 5. Phases 1 and 2 give nine samples; 0, 3 and 4 give ten.
   Each read precedes the updated 16-bit cursor store at `0x1182e564`
   and the sample store to the **old** slot in the ring at `0x1182e578`.
3. Ending at 1023 (1014 + 9) does not copy. Wrapping to 0 or 1 copies
   all 1024 words **after** collection, starting at the final cursor.
   Each becomes the low word of a doubleword at `0x118288a0` onward,
   with zero above it. Only then is the gate read. Gate 0 returns even
   after copying. For gate 1 the check stops at `0x1180fca4`, B3 =
   `0x11810194`, B15 = `0x118359a0`. A4 points just past the copy,
   B4 holds the newest sample, A6/B8 are zero, B6 points to the ring
   and A8 to the cursor. These register values do not establish a
   detector signature, FFT behavior, tone match or status update.

**After the tap returns**, the AF routine runs two common sections,
rereads `0x44`, then takes one of the tested tails. All six call sites
reach `0x11811aa8`. Below, addresses omit the common `0x118` prefix.

| Tone | Call site | Input → output | Numerator / denominator | History |
| --- | --- | --- | --- | --- |
| Both | `10540` | `270a0` → `35b68` | `32720` / `32730` | `32690` |
| Both | `1056c` | `35b68` → `35c28` | `32740` / `32750` | `32698` |
| 0 | `105b0` | `35c28` → `35b68` | `32760` / `32770` | `326a0` |
| 0 | `10648` | `35b68` → `270a0` | `32760` / `32770` | `326a8` |
| 3 | `10608` | `35c28` → `35b68` | `32780` / `32780` | `326b8` |
| 3 | `10620` | `35b68` → `35c28` | `3278c` / `32788` | `326c0` |
| 3 | `10648` | `35c28` → `270a0` | `32798` / `32790` | `326c8` |

Tone zero uses one coefficient set twice with separate histories. Tone 3
uses overlapping triples and pairs in **one** nine-word record. Neither
path reads `0x118327a8` or uses the history pair at `0x118326b0`.
The [synthetic vectors](../tests/dsp/fm-af.json) check all five tap
phases and the first three AF impulse outputs for each route. The
[Node test](../tests/dsp/fm-af.test.ts) checks the impulse outputs by
multiplying polynomials. The [Python tests](../tests/test_dsp_rx_fm_af.py)
compare the same vectors with the sample and memory model.

The [probe](../tests/ghidra/C674xProbe.java) runs the tap on the caller's
state in a separate schedule because the packet compiler cannot nest
`CALLP`. Both schedules include the real save and biquads. Each real
restore runs separately; a return bridge resumes AF only after the tap
returns. The [model](../tools/dsp_rx_fm_af_model.py) checks ordered
accesses and exact binary32 words, including overwritten buffers, both
history stores (the second follows the continuation), links, arguments
and guarded RAM. Eleven impulse or asymmetric blocks with clear or
seeded histories give 87 sections, nine AF returns and two detector
stops. No filter response, continuous receiver or bench result follows.

### Executing CTCSS initialization and detection

**A peak and a match are different results.** In these DSP 02-05 `cpu`
windows, a candidate can pass both power tests and still leave status
slot `0x23` clear. `dsp_ctcss_detect` checks the **cached** zero-based
selection and gate, not the current `0x44` command. The [tap](#executing-fm-af-and-the-ctcss-tap)
trials still stop at detector entry. The following calls start independently.

**Reset (`0x1180fc40`).** With two register seeds and nonzero RAM fill,
`dsp_ctcss_init` clears the 1,024-float ring at `0x1182e578`, then the four
history pairs at `0x1182e540`. It zeros the cursor and phase in that order.
The cache and gate stores (8 and 0) retire on the first isolated idle
advance after return. The previous result index, both powers and slot
`0x23` survive. The static caller `dsp_rx_if_filter_run` did not run here.

**Two detector trials link both FFT passes.** Starting at `0x1180fca4`
with A4 just past the FFT buffer, the detector calls [the stock FFT
helpers](#executing-the-fft-helpers) in order. At `0x11816200`, A4 is `0x118288a0`, B4 is `0x1181d090`, A6 is
1024 and B3 is `0x1180fcca`. At `0x11816ac0`, A4 again points to the
buffer, B4 is 1024 and B3 is `0x1180fcd4`. There is no call to the buffer
clear helper. One input is all zeros. The other alternates 16 real samples of
`+1/1024` with 16 of `−1/1024`, with zero imaginary parts. Bin 32 wins;
bin 96 is the strongest remaining competitor.

**Eleven more windows supply ordered FFT pairs** and a saved stack frame
at `0x1180fcd4`, skipping both transforms. All thirteen searches agree with
the [independent model](../tools/dsp_ctcss_model.py):

1. Read **50** consecutive unsigned halfwords at `0x1181e960` and the
   corresponding pairs, not the two trailing halfwords of the mapped span.
   Power is `real² + imaginary²`, rounding both squares and the sum to
   binary32. Keep the first maximum above zero. Equal powers of 25 at
   bins 29 and 30 select index 0, not 1.
2. Clear the winning pair and its two neighbors. The first word of the
   preceding pair clears **before** the winning power store at `0x1182e56c`.
   With **silence**, the center stays at bin 0: the six zero word stores
   also cover `0x11828898` and `0x1182889c`, the last eight bytes of the
   mapped TX staging buffer. The eight bytes before those survive. This
   observation does not establish any interaction with an active transmitter.
3. Scan bins **2 through 119** after clearing and store the largest power
   at `0x1182e570`. Reject a winner below binary32 `0.0001` or below five
   times that remaining power (rounded to binary32). The floor passes;
   its immediate predecessor fails. Powers 5 and 1 pass; increasing the
   rival's unit amplitude by one binary32 step fails. Larger values at 1
   and 120 do not compete. No detector trial reads `0x1181e958`–`0x1181e95f`.
   The first word is a [TX CTCSS input](#executing-tx-fm-pre-emphasis-and-ctcss),
   not evidence of an RX threshold load.
4. Store the accepted index or **50** at `0x1182e560`. Only an accepted
   index causes cache and gate reads (`0x1182e566`, `0x1182e568`). Write
   zero to `0x11832052`, then one only for a matching cache and nonzero
   gate. For index 3, cache `0x0103` or gate zero prevents the second
   store. Gate `0x0100` works. Changing only slot `0x44` from 0 to 4
   leaves accesses and results unchanged.

**Schedule boundary.** The packet compiler explores a short loop count
that collides with the first post-loop operation. In the disposable import,
the [probe](../tests/ghidra/C674xProbe.java) inserts four idle advances
after candidate selection, stops before a temporary branch and starts a
separate stock schedule at the fixed-count setup (`0x1180fe68`) on the
same state. Both reset and detector returns have two isolated idle
advances, with no caller or interrupt issuing. The checks compare ordered
data accesses, saved registers, return targets and guarded RAM.

The [Node model](../tools/dsp/ctcss.ts) replays all 15 windows with
synthetic bin and twiddle tables. Its [tests](../tests/dsp/ctcss.test.ts)
compare the square wave to a direct DFT and use the [power vectors](../tests/dsp/ctcss.json)
shared with the [offline Python tests](../tests/test_dsp_ctcss.py). These
windows do not establish continuous execution from the tap, interrupt
timing, physical tone frequencies or radio behavior.

### Executing prepared AF manual notch samples

On the verified [DSP `02-05` image](../data/stock-2022-12.toml), the
[RX probe](../tests/ghidra/C674xProbe.java) enters `dsp_af_filter_chain_run`
at `0x11809264` with a prepared mode and stack. Across all ten mode codes,
only AM (`5`) and FM (`6`) reach the manual notch call at `0x11809284`.
The FM window first reaches the FM AF call, whose substitute only returns
so the mode window can continue. The other modes skip to `0x1180928c`,
before the next stage. In both AM and FM the notch call passes the same
stack-local block (`B15 + 0xc08`) in `A4` and links to `0x1180928c`.

Separate calls execute `dsp_af_manual_notch_run` (`0x1180ca8c`) with that
sample and return boundary, ten prepared **48-float blocks**, and two
scratch-register seeds. The probe supplies command word `0x3b` and the two
116-byte banks at `0x11832c78` and `0x11832cec`; coefficients and histories
are synthetic, not the radio's settings.

- The low 12 bits of the selected bank's cached command gate processing.
  A matching disabled word leaves even an enabled-looking ready flag
  alone. A changed disabled word clears that bank's cache halfword to zero
  without switching banks or clearing either ready flag. Both cases bypass
  the samples; so does an enabled cache hit with neither bank ready. The
  bypasses preserve raw sample bits without sample stores.
- Each eligible bank runs six stock calls to `dsp_biquad_iir_section`
  (`0x11811aa8`) using shared coefficient pointers at bank offsets `+32`
  and `+52`, and six separate two-word histories starting at `+64`.
  Nonzero ready halfwords at `+112` allow each bank independently; the
  previous bank's own cached word is not the gate in these trials. One
  ready bank supplies the in-place output. A silent follow-on block tests
  history carry rather than a reset.
- When both banks run, the word at `0x11835ea4` is an **integer hold
  count**, not a float. Starting at 359 emits the previous-bank output and
  advances the count to 407. The next block keeps that count and uses the
  binary32 current-bank weight at `0x11835ea8` and its complement. It uses
  the weight before advancing it by binary32 1/360 for each sample while
  below one. A separate block starts at count 360 and weight one: both
  banks still run, but the weight is not written.

The [TypeScript checker](../tools/dsp/rx-af-manual-notch.ts) compares all
54 linked calls, their arguments and input blocks, and the final samples,
state, write footprints and guards. This is bounded `cpu` evidence. The
runner is not entered with an enabled cache miss; bank swaps on that path
and coefficient generation are not verified. The probe does not run the
IF or automatic notch, the full AF chain, or an ISR, and does not measure
filter response, physical operation or timing.

### Executing CW zero-beat

**Slot `0x22` holds a signed offset, not a match flag.** In the DSP 02-05
`cpu` checks, bins 76, 77 and 78 against a cached target of 600 give **−1,
0 and +1**. A crowded spectrum can also give zero. MAIN polls this word
at `0x11832050` via `0xa2`. These trials do not run the poll or the AF caller.

**Reset (`dsp_cw_zerobeat_init`, `0x1180e520`).** With two register seeds
and nonzero RAM fill, the linked `dsp_memset` clears 36 bytes starting at
`0x11832eb0`. Six doubleword stores clear the 48-byte history at
`0x11832ed8`, leaving the four intervening bytes untouched. Reset clears
`dsp_cw_zerobeat_busy` (`0x11835e0a`) but leaves both pointers, the
sample and FFT buffers and the old status word alone.

**Four independent calls start at `dsp_cw_zerobeat_fft_run` (`0x1180e560`).**
Each reads the cached pitch code and `dsp_reg_cw_pitch` (slot `0x42`,
`0x11832090`), then writes 1 to busy without testing its prior value.
On a miss the routine reads `0x42` again, saves the code at state offset
`+0` and stores ten times that code as binary32 at `+4`. A hit for 50
preserves a deliberately stale target of 600. All state offsets here are
decimal byte counts from `0x11832eb0`.

- A4 supplies **48 floats**. Six linked `dsp_biquad_iir_section` calls
  use the numerator triples at `0x11832e38`, denominator pairs at
  `0x11832e80` and successive history pairs. Two stack buffers alternate.
  The last section contributes indices **0, 3, …, 45** to the collection
  through the pointer at `0x11835e90`.
- The halfword cursor at `+16` advances from 0 to 16 or 480 to 496
  without changing status. Starting at 496 completes the collection and
  resets the cursor to zero. Both complete calls copy all 512 floats
  into complex pairs at `0x118288a0`, clearing each imaginary word first.
  They link [the stock FFT helpers](#executing-the-fft-helpers) in order:
  512-point butterflies with the table at `0x1181e090`, then permutation.
- `0x11835e94` points to the **power output**, not the FFT pairs. The
  probe supplies `0x118298a0` for collection and `0x1182a0a0` for powers
  in one complete call and swaps those addresses for the other. The FFT
  base stays fixed. Neither pointer advances. These calls do not establish
  who sets the pointers.

**Eleven more trials start at `0x1180e798` with supplied ordered spectra**
and a saved frame. They skip filtering and both FFT passes. These and the
two complete calls agree with the [Python model](../tools/dsp_cw_zerobeat_model.py):

1. Store all 512 powers, rounding each square and the sum to binary32.
   Keep the first maximum at `+18`: equal powers of 25 at bins 77 and 78
   select 77. Bin 511 can win. Silence leaves bin 0.
2. Count powers **strictly above** binary32 `0.707` times the peak,
   including the peak itself when positive. With a unit peak at 64 and
   ten other powers equal to the threshold, the offset survives. Raising
   those ten imaginary components by one binary32 step suppresses it.
   Raising only nine competitors does not. Halving all eleven amplitudes
   in the rejected case still suppresses the offset.
3. Store `7.8125 × bin + 0.5` at `+24`. Subtract the cached target, limit
   the difference to `−990…+990` and bias nonzero differences by 5 away
   from zero (`+28`). The tested offsets match multiplication by binary32
   `0.1` and truncation toward zero. Changing only the supplied target
   from 600 to 500 changes bin 78's result from +1 to +11.
4. With at most ten qualifying powers, clear the flag at `+32` and store
   the offset at `+8`. With eleven, store zero at `+8` and then set the
   flag to 1. Copy the result to slot `0x22`. All returns clear busy.
   The linked silence trial with pitch code 105 gives **−99**, not zero.
   The other linked trial starts with 496 supplied samples alternating
   four `+1/128` and four `−1/128`, then adds 16 results from filtering an
   impulse. Bin 64 wins and the stale target of 600 gives **−10**.

The [probe](../tests/ghidra/C674xProbe.java) checks ordered data accesses,
call arguments, guarded RAM and returns. Reset has two isolated idle
advances after return. The other trials stop before the temporary branch
at the restore entry and run the stock register restore separately on the
same state. The [Node model](../tools/dsp/cw-zerobeat.ts) uses synthetic
coefficients and twiddles. Its [tests](../tests/dsp/cw-zerobeat.test.ts)
check a direct DFT and share [offset cases](../tests/dsp/cw-zerobeat.json)
with the [offline Python tests](../tests/test_dsp_cw_zerobeat.py). These
checks do not establish continuous collection, mode dispatch, timing,
physical frequencies or on-radio response.

### Executing SSB receive quadrature

**The sample routine reads one stream twice. Only the second product goes
through the four biquads.** In these DSP 02-05 `cpu` windows, changing
from mode 0 to 1 changes the caller path and the [setup](#executing-rx-demodulator-setup)
argument, **not** either result. The halfword at `0x1183206e` selects the
path. With the same varied input, phase zero and reset history, the two
SSB paths produce identical samples, as do the two CW controls:

| Mode | A4 at init | Caller continuation | Multiplier in A9 at sample entry |
| --- | ---: | --- | ---: |
| 0 / 1 | 1 / 0 | `0x11813636` / `0x1181352e` | 1.93 |
| 2 / 7 | 0 / 1 | `0x11813676` / `0x1181356e` | 2.05 |

The caller (`0x11813460`) scales 384 binary32 words **in place** at
`0x11826aa0`. The last pair commits during the five call-delay cycles.
At `dsp_rx_demod_ssb_run` (`0x11815784`), A4 is now this **address**, not
a sideband flag. B4 is `0x118270a0`, B3 is `0x118136b0` and B15 is
`0x11835cd8`. The [separate IF bank](#rx-if-filter-bank-and-cw--ssb--cw-mode-switching-filterstsv)
has distinct sideband selections (`stock-binary`). These windows start
with a supplied ready bank; they do not establish how the radio separates
sidebands.

**Advance before lookup.** A single halfword read at `0x11835edc` gives
`p`. Word `i` uses `(p + 1 + i) mod 4` for **both** tables. The single
halfword store, during the first section's call delay, puts back `p`
after 384 steps. For phase zero and positive inputs, the first product
is nonzero on even word indices, alternating from positive. The second
is nonzero on odd indices, alternating from negative.
There is no decimation here. The [model](../tools/dsp/rx-ssb.ts)
uses the actual `.cinit` records, not unit sinusoids or fitted gains.
Each multiplication rounds to binary32, including the sign of zero.

- The product with `0x118331a8` stays at `0x118270a0`.
- The product with `0x118331b8` goes to `0x118356a0` on the stack. Four
  calls to `0x11811aa8` each process **all 384 words**, writing in turn
  to `0x11834aa0`, `0x118350a0`, `0x11834aa0` again and finally
  `0x118276a0` (B4 + 1536). Each takes the next numerator triple at
  `0x11833268`, denominator pair at `0x11833298` and history pair at
  `0x11833168`. The second history store lands **after** each return to
  `0x11815850`, `0x1181586c`, `0x1181588c` or `0x118158b4`.

**Only the first 32 of the 64 state bytes participate in filtering.**
Mode 0 runs from phases 0–3 both with stock reset and with reset skipped
and all 16 words distinct and nonzero. History changes the cascade, not
the direct product. Changing just the word at +60, which survives reset,
changes neither result. No sample access touches that word. Modes 1, 2
and 7 and an impulse pair (+1 at word 352, −1 at 353) complete the 13
cases. Two register seeds and two [slot `0x52`](#what-reads-slot-0x52)
values give 52 blocks and 208 sections. At phase 0, changing mode 0 to 2 on
the varied input changes 383 scaled words, 191 direct products and 383
terminal words. Neither byte of `0x52` is accessed for `0x0032` or `0xab57`.

The [probe](../tests/ghidra/C674xProbe.java) starts at the [frame gate](#executing-the-rx-frame-handoff).
The dispatcher and initializer share a schedule. Nested calls require a
separate sample schedule on the same state after the five delay cycles.
It includes the stock save and all four sections. The stock restore runs
separately after its call delay and returns to `0x118136b0`, where the
check stops. No graph-closing stub issues. Ordered accesses, widths,
arguments, links, intermediate stores (including the overwritten array),
guarded RAM and restored registers are checked exactly. This does not run
the following AF chain or test continuous execution, filter response,
audio or hardware.

**Probe cost:** Only these SSB trials use paged storage for Ghidra's
`UNIQUE` space (p-code temporaries), with an initialization bit per byte.
The executor, registers, RAM, access guards and step limits are unchanged.
Four private comparisons against the standard storage (reset, retained
history, impulses and a CW control) matched every event and snapshot byte.
The probe also checks overlapping and cross-page transfers, holes and
reset for the 1-, 2-, 4- and 8-byte temporary widths.

The `rx` shard requires [eight catalog frames](../data/dsp-reports.toml),
one for each seed (`0` or `0x5a5a5a5a`), slot `0x52` value (`0x0032` or
`0xab57`), and half-open block range (`[0, 8)` or `[8, 13)`). Each starts
with its four-byte little-endian ordinal and 112 coefficient bytes read
from initialized trial RAM. The 706,440- and 441,851-byte frames fit the
unchanged 1 MiB per-request limit. The runner requires the full catalog
sequence, checks every ordinal and compares all 112 coefficient bytes in
each frame with four independently decoded `.cinit` records. The
[restricted TypeScript checker](../tools/dsp/rx-ssb-frames.ts) replays each
complete frame and pins the stock table fingerprints; synthetic windows
cannot meet the stock counts. The [Python model](../tools/dsp_rx_ssb_model.py)
still replays the joined public TypeScript fixtures in offline tests, but
no longer replays the aggregate stock report. Only after all selected
checks pass does the runner print the `rx-ssb-quadrature` SHA-256
fingerprints, not the bytes, for the verified DSP 02-05 tables at
`0x118331a8` (16 bytes), `0x118331b8` (16), `0x11833268` (48) and
`0x11833298` (32).

### Following DVS repeats from INT5 to UART0

Two periodic notifications now have a checked producer. With the link
open and TX active, supply `0x12` at `0x1183220e` and `0x13` at
`0x11832220`. One [command task](#executing-the-uart0-command-parser)
call with an empty RX ring sends `c7 21 c7 42` and arms these halfwords:

| Source | Count | Pending |
| --- | --- | --- |
| `0x11832210` | `0x11832212` | `0x11832214` |
| `0x1183221a` | `0x11832216` | `0x11832218` |

For each nonzero source, INT5 increments its counter and reads back the
stored halfword. If it exceeds 100, INT5 clears the counter and copies
the source to the pending word. A seeded `0xffff` instead wraps to zero
without posting. A zero source skips the counter entirely.

With RAM shared across calls, empty task calls after blocks **100, 101
and 102** send nothing, the same four bytes, then nothing. Lowering TX
only for service after block 101 suppresses the repeat and clears both
sources and pending words. Restoring TX does not replay the messages.
The [restricted TypeScript checker](../tools/dsp/audio-output.ts) checks both
sequences for two register seeds: 102 blocks plus two counter controls each,
**416 output blocks** total. It compares ordered memory accesses, notification
state and UART port writes with transmitter readiness supplied. The `tx` shard
reads the 622,636-byte `audio-out` report once and requires 432 records: the
416 output blocks plus 16 task snapshots. The public Python model remains in
[offline differential tests](../tests/test_dsp_tx_audio_parity.py); it does not
replay stock records.

The probe supplies the staging cursor from the current base and index
each block. It stops before register restore at `0x11804580`, allowing
two idle cycles for the last pending store in the disposable import.
The closing branch and decoder lookahead through `0x118045ff` do not
execute. No physical DMA, interrupt timing, DVS recording or playback
is established. The initial requests are injected, not inferred from
an operator action.

### From DVS commands to UART notifications

The [probe](#executing-the-command-table-initializer) and its
[ordered model](../tools/dsp/voice.ts) trace the initial requests
from the stock command parser, **without writing the notification words**.
A write to slot `0x47` is still just a register write. The UART task
ACKs it before the separately invoked DVS parser decides what to do.

The initializer at `0x1180af44` makes 11 stores in the 40-byte block at
`0x11833300`. It sets the first flash pointer and a limit of 7, clears
the cached command, level, channel fields, state and four working words,
but leaves halfwords at +2 and +18 alone (decimal offsets). The query
at `0x1180af30` returns 1 only for state **2** among states 0–4 tested.
It isn't a general busy flag: it returns 0 even in state 4.

The parser (`0x1180a804`) compares the signed command at `0x1183209a`
with the unsigned cached halfword. Repeating an identical word normally
skips decoding, but words with bit 15 set are decoded again. Bits 15–12
select the operation. Bits 11–8 select a channel: **5–14 become 4, but
15 stays 15**. Its pointer at `0x1181ea94` aliases channel 0's destination,
not channel 4's. The low byte times binary32 0.01 is stored at
`0x11833304` before a second store caps values above 1. This does not
establish how audio uses that level.

| Operation | Observed transition | Initial status on empty UART service |
| --- | --- | --- |
| 1 | Supplied first flash halfword `0xffff` → state 2, clear two working words | None |
| 2 | Supplied `0x5252` → state 4 | None |
| 1 with `0x5252` or 2 with `0xffff` | State 0, clear both command and cache | `0x40 + channel` |
| 3 | State 1 without reading flash; limit 7, or 39 on channel 15 | None |
| 0 from state 2 | State 3 | `0x10 + channel` |
| 0 from state 4 | Zero level and state | `0x20 + channel` |
| 0 from 0 or 1 | Zero state and level | None |

Each status follows `0xc7`. The parser posts channel **plus one** at
`0x1183221c`, `0x1183220e` or `0x11832220` respectively for the
`0x10`, `0x20` and `0x40` families. The stop word supplies the channel,
even when it differs from the start. In particular, starting channel 1
with `0x2164` then stopping with `0x0200` gives `c7 22`, not `c7 21`.
[MAIN checks its own channel and expected reply](main-dsp-protocol.md#dvs-notifications-on-main)
before latching that status.
The first replies are the same with TX high or low. Only TX high arms
repeats in this sequence. After 100 more [INT5 output blocks](#following-dvs-repeats-from-int5-to-uart0)
there is no reply. After 101 the task repeats the last two eligible
statuses, `c7 22 c7 40`, not the earlier `0x10`-family stop.

Per register seed the isolated sweep tries all 256 high bytes against
both supplied headers at level 100 and all 256 low bytes for high byte
`0x21`, parsing twice per case. Operations 4–15 update decoded fields
but leave the state at 0 in this sweep. Two more trials each feed 13
writes through the stock UART receive ring, low byte first, with link
open and transmitter ready. They retain RAM across the parser, query,
empty UART calls and 101 output blocks. Across two seeds that's 3,124
parser/query pairs and 404 output blocks. The parser can reuse B3 after
taking its return: check the actual destination and stack, then supply
a fresh link for the query. As in other isolated routines, two idle
advances allow pending stores to finish. The probe checks accesses, not task
timing. These are synthetic channel headers and supplied post-envelope
samples, not NOR operation, recorded audio, MAIN traffic or radio tests.

The `tx` shard requires the [cataloged](../data/dsp-reports.toml) `voice`
report (1,009,410 bytes, 3,588 records) independently of gain-math shadow
checking. The runner passes a single bounded read to the [restricted
TypeScript checker](../tools/dsp/voice.ts). The existing payload limit puts
`voice` in its own request when checking the full TX shard.

### From DVS erase requests to completion

Operation 3 starts an erase sequence, not an immediate completion reply.
For channel 2 the UART task first sends the usual command ACK. The DSP
later sends `c7 32` after the eighth address reports ready. Supplying
`0x3f00` instead covers **40 addresses** and ends in `c7 3f`, the
[status MAIN skips](main-dsp-protocol.md#dvs-notifications-on-main).
[MAIN queues that word only when requested](main-dsp-protocol.md#when-main-queues-the-dvs-initialization-command).
These are separate CPU checks with supplied flash reads, not an observed
boot sequence or evidence of any physical erase.

The [stock probe](../tests/ghidra/C674xProbe.java) feeds operation 3 through
UART0, executes the parser and active query, then calls `0x1180ac34`
while the stage is 1. Each call returns before the next empty UART task
call. The [model](../tools/dsp/voice-erase.ts) checks the ordered accesses:

- With phase `0x11833318` clear, the helper issues six halfword stores in
  simulated CS2 space. The last targets the current address. It sets phase
  to 1 without advancing the pointer or reading a result.
- With phase 1, supplied halfwords `0x0000` and `0xfffe` leave the entire
  state alone. A supplied `0xffff` makes the helper read the limit and index.
  If the index is still below the limit, it increments the index, advances
  the pointer by `0x10000` and clears phase for the next request.
- On the final address, it clears the stage and cached command, posts
  selected channel plus one at `0x1183221e` and clears slot `0x47`. It
  leaves the final index, pointer and phase intact. UART service emits
  the completion once, with no repeat source armed even with TX set.
  A second empty call sends nothing.

The index starts at zero. Ordinary selectors use the inclusive limit 7;
5–14 select channel 4. Selector 15 starts at channel 0's base and uses
limit 39, spanning all five ordinary ranges. Across all 16 selectors,
two TX settings and two register seeds, the probe checks 640 requests
and 1,920 polls. It supplies the same two non-ready values and one ready
value per address, not a device model or measured poll count. The probe
invokes the helper directly, not through the RX or TX audio dispatchers.

The TX shard requires the 201,048-byte `erases` report in the
[stock catalog](../data/dsp-reports.toml). The runner passes a single bounded
read to the [restricted TypeScript checker](../tools/dsp/voice-erase.ts),
which checks the entire two-seed schedule: 2,560 erase steps and 128 start
and drain records. This is required even without gain-math shadow checking.

### Staging and stopping a DVS recording

**The helper at `0x1180aa78` finishes a recording. It does not read one
back.** It issues a final transfer even if the previous call filled a
whole group. In that case all 16 final positions are `0xffff`. The
[stock DSP check](../tests/ghidra/C674xProbe.java) observes ordered CPU
accesses in disposable memory, not the contents of a programmed device.

1. Start through UART0 with operation 1 and a supplied `0xffff` header.
   The [parser](#from-dvs-commands-to-uart-notifications) enters stage 2
   and clears both the sample count at `0x11833320` and the full-group
   count at `0x11833324`.
2. Supply four signed halfwords per call to `0x1180ab28`. A4 points to
   `0x11825ea0` as test storage, not a traced caller argument. The helper
   appends them at `0x11833328`, replacing `-1` with `-2`. That keeps
   `0xffff` out of the sample data. At 16 samples it clears the fill
   count and issues a transfer. The 16 data stores go to consecutive
   halfwords, then a separate confirmation store targets the first address
   again. The pointer advances by 32 bytes and the group count goes up by
   one. There is no CS2 access on the intervening calls.
3. An explicit stop enters stage 3 and posts the stop command’s channel.
   For example, recording channel 2 then stopping on 3 gives `c7 13`
   while the data still goes to channel 2. A full group can also trigger
   stage 3 without a stop command: when the new count reaches or exceeds
   **15,000** (the word at `0x1181ea7c`), the helper posts the current
   channel. In both cases an empty UART call sends the status **before**
   the probe invokes the final helper. This is not a flash completion ACK.
4. In stage 3, `0x1180aa78` reads the low halfword of the fill count,
   pads the remaining positions and issues another 16-word transfer. It
   clears the stage and advances the pointer, without changing either
   count or posting another status.

The [model](../tools/dsp/voice-recording.ts) checks 832 four-sample calls and
192 final transfers. Each combination of channels 0, 2, 4 and 15, two TX
flags and two register seeds gets stops after zero through eight blocks.
Three extra cases per combination preload **only** the group count with
14,998, 14,999 or 15,000. These are boundary checks, not long recordings.
The parser and append helper can reuse B3 after taking their return; the
probe checks destination and stack and supplies a fresh link for the next
call. It calls the helpers directly, not through the audio dispatchers.
It does not execute float conversion, playback or NOR device behavior.

### From four TX floats to a DVS recording

**The TX hook converts four samples even when it won’t record them.**
The [CPU probe](../tests/ghidra/C674xProbe.java) starts at `0x1180ba48`
with four supplied floats in the [first baseband block](#from-32-tx-samples-to-four)
(stack offset 264). The caller passes that address to `0x1180ad50`.
After parsing slot `0x47`, the hook multiplies each float by **32,767**
in binary32, calls `c6xabi_fixfi` (`0x11816e00`) and stores the low
halfword of the integer on its own stack. The command level changes
[playback](#following-dvs-playback-through-the-rx-hook), but levels 0,
37, 100 and 255 give identical recording samples here.

- `−1.0` gives `−32767`, not the `0xffff` marker. `−0.5` gives `−16383`
  (truncation toward zero). With an input of `−1.5 / 32767`, the stack
  **does** hold `0xffff`. Only the [append helper](#staging-and-stopping-a-dvs-recording)
  replaces it with `0xfffe` in the recording buffer.
- The halfword store does not saturate. With the deliberately out-of-range
  inputs `+2.0` and `−2.0`, the stored signed values are `−2` and `+2`.
  This does not establish which amplitudes reach the hook on a radio.

The dispatcher at `0x1180ad00` reads the stage at `0x11833310`. Only
stage 2 consumes the four new halfwords.

| Stage | Target from `0x1181ec0c` | Checked action |
| --- | --- | --- |
| 0 or 4 | `0x1180ad4c` | Return without a helper, including during playback. |
| 1 | `0x1180ad48` | Call `0x1180ac34` to issue an erase request, then on another call poll a supplied `0xfffe`. |
| 2 | `0x1180ad40` | Call `0x1180ab28` five times across five blocks: one full group and four more samples. |
| 3 | `0x1180ad36` | Call `0x1180aa78` to pad and flush that partial group on stop. The next call sees stage 0. |

A rejected recording header also gives stage 0. A separate control
injects stage 5 with an unchanged command: no table read, just a stage
clear. The isolated dispatch schedule allows two idle advances after
return for that pending store.

**Execution boundary.** The probe supplies the caller frame, floats,
command words, headers and poll value. It splits the caller, hook,
dispatch and register restore at call boundaries on shared state because
the scheduler cannot nest these calls. The real handlers run inside the
dispatch schedule. As on RX, the probe specializes the computed branch
in a disposable import, restores it and checks the original branch with
live A0 on the sixth visit to `0x1180ad28` (the first five are idle).
It verifies target reach, helper links, stack guards and the return to
`0x1180ba50`. Across two register seeds, all 66 calls and 264 conversion
operands are checked, with every memory access compared in order to the
[model](../tools/dsp/tx-voice.ts). This window does not run the earlier
baseband filters, UART service, a NOR device or a live TX path.

### Following DVS playback through the RX hook

**Only the first halfword of each four-sample block ends playback.**
The recording helpers [reserve `0xffff` for padding](#staging-and-stopping-a-dvs-recording).
In the RX hook, putting that value in position 2, 3 or 4 instead gives
an ordinary signed sample of −1. The test supplies these out-of-pattern
values to distinguish a block check from a per-sample check.

The [CPU probe](../tests/ghidra/C674xProbe.java) feeds operation 2
through UART0. It then calls `0x1180ae68` with A4 pointing to a test
output buffer. Each call runs both the command parser and the RX
dispatcher (`0x1180adb8`). The dispatcher uses the table at `0x1181ec20`,
**not** the adjacent TX table at `0x1181ec0c`.

- With stage 4, the dispatcher tests the first halfword at the current
  pointer. If it is not `0xffff`, the dispatcher advances the pointer by
  eight bytes and returns the **old** address. The hook reads the first
  halfword again and the following three, multiplies each signed value by
  the binary32 reciprocal of 32,767 and then by the level at `0x11833304`.
  It writes four floats and returns 1, even at zero level. At unity gain,
  −32,768 gives a value just below −1; there is no clamp in this hook.
- A leading `0xffff` **after** a valid start clears the stage, posts
  channel plus one at `0x1183220e` and clears both slot `0x47` and the
  cached command. The hook returns 0 without advancing the pointer,
  reading three more samples or writing output. The next empty UART call
  sends `c7 22` for channel 2. Only with TX set does it arm the
  [repeat source](#following-dvs-repeats-from-int5-to-uart0).
- The same marker **on entry to operation 2** is a header rejection
  (`c7 42` on channel 2). That leaves stage 0. A separate operation 1
  control accepts the header and enters stage 2. Both stages take the
  no-output target and return 0.

**Execution boundary.** The scheduler cannot follow the computed branch
at `0x1180ade0`. In a disposable import the probe compiles one schedule
per target with a direct branch and the same five idle cycles, then
restores the original instruction. On each call it separately executes
the original branch’s SLEIGH operations with A0 from the issue cycle.
The result must agree with the scheduled target, which the hook must
reach. The [independent model](../tools/dsp/voice-playback.ts) also checks
the address and value of the table load, every sample access and output
bit, the return value and the notification state after UART service.

Across channels 0, 2, 4 and 15, two TX flags and two register seeds,
each of seven levels (0, 1, 37, 99, 100, 101 and 255) gets three audio
blocks, a terminal marker and an idle call. With both controls that makes
592 calls and 1,344 output samples. The test supplies the halfwords and
call order. It does not run stages 1 or 3 through this dispatcher, the
surrounding AF chain, a NOR device or an actual recording round trip.

#### Where playback replaces AF samples

A [separate caller window](../tests/ghidra/C674xProbe.java) starts at
`0x11809340` inside `dsp_af_filter_chain_run`. It calls the hook **12 times**
with consecutive four-float destinations beginning at the supplied stack
pointer plus `0xc08`. Playback replaces the covered floats. The hook still
runs after a stop, but leaves the remaining destinations alone. With the
marker just after the fifth block, for example, the first 20 floats change
and the last 28 retain their supplied values.

The probe supplies a stack frame, a control word and distinct placeholders
for all 48 floats plus guards. At each call it runs the RX schedule on the
same state with the actual argument, checks the return to `0x11809350` and
resumes the caller through a temporary return stub. It stops before
`0x11809368`, after the loop branch’s five idle cycles. UART service runs
**once after the window**, not between blocks.

The five cases per seed supply 0, 1, 5, 11 or 12 playable blocks before the
marker. Zero rejects the header. With 12 the marker is beyond the last
call and no completion is posted. Those ten windows add 120 calls and
232 output samples, bringing the total to **712 calls and 1,576 samples**.
Neither the preceding AF processing nor the later filtering runs here.

The `tx` shard requires restricted TypeScript validation of a single
bounded read for each of these [cataloged](../data/dsp-reports.toml) reports:
[`recordings`](../tools/dsp/voice-recording.ts) (1,360 records, 392,256
bytes), [`playback`](../tools/dsp/voice-playback.ts) (602 records including
the ten AF windows, 128,066 bytes), and [`tx-voice`](../tools/dsp/tx-voice.ts)
(66 records, 39,716 bytes). These are report checks, independent of optional
gain-math shadowing. They do not extend the probe schedules or test a NOR
device or radio.

### Executing CW key transitions

The [same probe](#executing-the-command-table-initializer) also executes
key down (`0x1180c1d0`) and key up (`0x1180c208`) in isolation. The only
RAM input is the release subdivision count (2, 4 or 6) for key up.
With two register seeds, each edge writes the expected index, substep,
linear gain, active flag and direction. The schedule observes 2, then 6,
then all 12 destination bytes written at return and after two idle advances.
That drain assumes no caller, interrupt or observer issues in between.

These `cpu` checks establish the starting conditions. A [separate run](#executing-the-cw-envelope)
follows each edge through the complete ramp with a stable shape.

### CW envelope prediction

The two 99-entry initializers at `0x11831aa0` and `0x11831c30` both rise.
The first follows a half-cosine; the second is linear. Both have 96
intervals and two extra unity entries. The pointer at `0x11835ec4` selects
the first for both directions. We found no selection of the second in
CW setup, INT5 or shape update; that does not prove it is unused elsewhere.

[`gain_samples`](../ft891study/cw_envelope.py) predicts the post-modulation
gains for one fresh edge with stable opcode `0x5a`. For example, run
`python -c 'from ft891study.cw_envelope import gain_samples; print(len(gain_samples(3, key_down=True)))'`
for the number of samples including the final block's endpoint hold.

| Wire value | Model | First unity on attack | First zero on release | 32-sample blocks |
| --- | --- | ---: | ---: | ---: |
| 1 | arithmetic step | 434 | 433 | 14 |
| 2 | 2 subdivisions | 190 | 188 | 6 |
| 3 | 4 subdivisions | 378 | 374 | 12 |
| 4 | 6 subdivisions | 566 | 560 | 18 |

Positions start at one. **All eight endpoints match stock execution.**
With unit input, shape 1 exceeds unity on sample 433 and settles at unity
on 434. Release reaches zero one sample earlier. The interpolated ramps
also differ by direction. When the interval rolls over on the last sample
of a block, the next call picks up the saved substep (N−1 on attack, 1 on
release), not the local reset. The model includes that carry.

### Executing the CW envelope

The [probe](../tests/ghidra/C674xProbe.java) runs `dsp_cw_tx_env_init`
(`0x1180c100`), the stock key helper and `dsp_cw_tx_wave_shape_update`
(`0x1180c240`) with the same RAM and a [supplied division result](#changing-cw-shape-at-a-block-boundary).
In the stable trials the selection and cached shape match throughout.
It checks one extra 32-sample call after each ramp. The last ramp block
clears the active flag. With the key still down the next call **does not
write the sample buffer**. After release it **writes zeros** to the buffer.

The [stable comparison](../tools/dsp/cw-wave.ts) covers 108 blocks per seed:
100 ramp blocks and eight holds. One seed uses unit samples, the other
varies the amplitude within and between blocks. With the private `.cinit`
curve, all **6,912 output floats** and 216 block-end flags match bit for
bit. The probe copies the curve from its image offset, while the runner
finds it by initialization destination. The linear table is absent from
executor RAM. Shape 1 reads the pointer but runs with both tables absent.

The analytical half-cosine differs from the initialized curve at four
entries. Substituting it in the model changes 74 unit-input samples by
less than `5e-10` each, without moving an endpoint. The exact check uses
the initialized values rather than accepting a tolerance.

At the final call the probe checks the link and five idle cycles before
switching to the stock register restore. The temporary branch that closes
the graph at that entry never runs.

### Changing CW shape at a block boundary

The setup routine clears the table index and key-down flag, caches the
shape, and binds the raised cosine. It sets **both** subdivision counts
to 2 for shapes 1 and 2, 4 for shape 3 and 6 for shape 4. Even the
arithmetic shape seeds a release count. In synthetic setup controls, 0,
5, 998, 1000 and `0xffff` select 4. The value 999 still sets the cache
and pointer but writes neither count nor reciprocal. Those controls are
not additional menu options.

For each of the 12 changes between distinct shapes, the probe replaces
`0x118320c0` between the first and second calls, without another key edge.
The second call refreshes both parameter pairs, even for 1 ↔ 2 where the
count does not change. The four unchanged pairs skip the refresh.

**A new shape does not mean a fresh edge.** The arithmetic gain and
table position are separate. Switching to shape 1 after one interpolated
block starts from the arithmetic gain left by the edge helper. Between
table shapes, the old substep is used with the new divisor. For example,
attack 3 → 2 reaches index 8 and substep 3 at the boundary. Sample 33
uses **3/2 of the interval** from entry 8 to 9, then sample 34 returns
to entry 9. This is a local reversal, not a gain above unity.

[`change_samples`](../ft891study/cw_envelope.py) models those two blocks.
The change trials add 48 blocks per seed to the stable runs. Across both
seeds all 9,984 output floats and 312 active flags match. The comparison
covers a change at sample 33 only, not arbitrary switching or an observed
MAIN command sequence.

The `core` shard uses the [restricted TypeScript checker](../tools/dsp/cw-wave.ts)
to replay `ramps`. The runner reads the 40,560-byte file once and prefixes
the exact 396-byte curve from `.cinit` destination `0x11831aa0` in the
verified image to the unchanged report. The [catalog](../data/dsp-reports.toml)
requires 312 stock blocks in the 40,956-byte frame. TypeScript checks the
curve against the pinned stock SHA-256; the
[synthetic half-cosine](../tests/dsp/cw-wave.test.ts) cannot satisfy the
stock counts.

**Division is a controlled boundary.** The CW shape probe does not follow
the [software divider](#executing-software-division). At each expected call
the probe checks the numerator and divisor and supplies single-precision
`1/N` through a temporary return. It executes the stock float-to-integer
conversion and checks the exact parameter writes. These checks do not
establish the divider's own rounding, physical keying time or the RF
waveform. The [INT5 input fade](#executing-the-int5-tx-input-and-fade)
is a separate use of the same table.

## Peripheral driver layer and math/RTS library (`drivers.tsv`, `math-rts.tsv`)

- **TI C674x StarterWare drivers (`data/map/DSP-02-05/drivers.tsv`, 58 functions):** All low-level peripheral register wrappers are mapped: **EDMA3CC** (`edma3_init`, `edma3_request_channel`, `edma3_set_param`, `edma3_clear_channel_events`, `edma3_enable_channel_event`, `dsp_edma3_audio_setup`), **McASP0 + AFIFO** (33 `mcasp_*` wrappers covering TX/RX reset, format, TDM slots, frame sync, clock/polarity/check, serializers, AFIFO, and pin direction), **ePWM1** (12 `epwm_*` wrappers covering timebase, compare A/B shadow load, action qualifier, dead-band, trip-zone, and chopper), **Timer64P2** (`timer_configure`, `timer_period_set`, `timer_enable`, `timer_int_enable`, `timer_int_status_clear`), and `dsp_pllc0_delay` (`0x11814200`).
- **Math, FFT, and TI C6000 RTS library (`data/map/DSP-02-05/math-rts.tsv`, 41 functions):** Maps the shared radix-2 FFT (`dsp_fft_radix2` `0x11816200`, `dsp_fft_bitrev` `0x11816ac0`, `dsp_fft_buf_clear` `0x11817040`), NCO/DC-blocker/FIR helpers (`dsp_nco_cos_step`, `dsp_nco_sin_step`, `dsp_math_cosf`, `dsp_math_sinf`, `dsp_apf_sine`, `dsp_dc_blocker_step`, `dsp_fir_step_mod`, `dsp_fast_sqrtf`), and TI C6000 RTS float/double/integer helpers (`c6xabi_cosf`, `c6xabi_tanf`, `c6xabi_atan2f`, `c6xabi_sqrtf`, `c6xabi_expf`, `c6xabi_pow10f`, `c6xabi_log10f`, `c6xabi_divf_soft`, `c6xabi_divd`, `c6xabi_divu`, `c6xabi_remi`, `c6xabi_frexpf`, `c6xabi_ldexpf`, `dsp_split_double` (the [modf-like splitter](#executing-the-double-precision-splitter)), `c6xabi_ldexp_d`, `c6xabi_roundf`, `c6xabi_truncf`, `dsp_memcpy`, `c6xabi_abort`, `c6xabi_halt`); also maps the [statically interpreted double-precision exponential helpers](#executing-the-double-precision-splitter) (`c6xabi_log10_d`, `c6xabi_math_log_d`) and the [unsigned high-half multiply helper](#executing-the-unsigned-high-half-multiply) `dsp_mulhi_u64` (`0x11814420`), reaching **100% (277/277) function-name coverage across DSP `02-05`**.

### Executing the memory helpers

**With 19 bytes in A6, the byte copy moves all 19 while the float-block
copy moves only 16.** The DSP 02-05 `core` [probe](../tests/ghidra/C674xProbe.java)
checks the two byte helpers unmodified (`cpu`). For the float-block
helper the evidence covers only the **data path with a delayed return**.
These are direct entries, separate from the [command-table clear](#executing-the-command-table-initializer),
[UART ring fills](#executing-the-uart0-ring-initializer) and
[RX cut initializers](#executing-boot-af-and-rx-cut-initialization).

- **`dsp_memset` (`0x11816780`, 96 calls):** The fill is the low byte
  of B4 (`0x123456a5`, zero and −1; lengths up to 38 bytes). If the count
  **exceeds** the gap to the next eight-byte boundary, stores of 1, 2 and
  4 bytes, as needed in that order, close the gap. At offset 1, a count
  of 7 gives seven byte events; 8 gives a byte, halfword, word and byte.
  Each full 16-byte group then uses two doubleword stores. The remainder
  appears as byte stores. Up to two bytes can still be pending at return.
- **`dsp_memcpy` (`0x11816c20`, 86 calls):** For byte counts `N` of
  0–32, 40, 48–55 and 128, reads from B4 and writes to A4 appear as
  byte events, including unaligned wide transfers. Below 24 bytes all
  reads precede all writes. The first `N mod 8` bytes land
  before return and each remaining group of eight on a separate idle
  advance. At 24 bytes and above the probe sees a read then a write of
  the first `16 + (N mod 8)` bytes. The loop reads up to three groups of
  eight ahead, then writes the oldest group before reading the next.
  Both byte helpers make no data accesses at count zero.
- **`dsp_copy_float_block` (`0x11817180`, 20 trials, modified return):**
  The scheduler cannot land the return while the loop drains. The probe
  moves the B3 return two idle cycles later in the disposable import and
  restores the original words after compilation. On disjoint, word-aligned
  buffers this schedule reads up to seven words from B4 before storing
  the first at A4. It copies only whole words, preserving raw bits such
  as negative zero and a NaN payload. The tested byte counts are 16–20,
  24, 28, 32, 35 and 128. The loop accounts for four words up front.
  **No counts below 16 or stock return timing were tested.**

Each trial starts with a drained pipeline and fresh RAM. On the tested
schedules A4 still points to the original destination at return through
B3, and the stack pointer is unchanged. This does not establish a C
return type. The [stock report catalog](../data/dsp-reports.toml) routes
all 52,638 bytes of the `core` shard's `memory-helpers` report to the
[TypeScript checker](../tools/dsp/memory-helpers.ts). It checks ordered
accesses, two idle advances after each return, registers and complete
buffers (eight guard bytes per end), including the unchanged copy source.
The [Node tests](../tests/dsp/memory-helpers.test.ts) pin the bytes and
boundaries of all 202 records from the former Python synthetic schedule.
They also reject early stores, corrupted idle markers, returns and buffer
guards, and missing or extra data.
Two register seeds exercise all eight destination offsets
for the byte helpers and all eight source offsets for `dsp_memcpy`.
These are not bus transactions, overlapping copies, caller runs or
hardware observations.

### Executing the FFT helpers

**The first pass leaves the frequency bins in bit-reversed order.** For
example, with eight complex samples the pairs in memory represent bins
`0, 4, 2, 6, 1, 5, 3, 7`. The second pass swaps pairs 1 and 4, then 3
and 6. Neither pass divides by the sample count. A unit impulse at sample
1 gives `−i` in bin 2 and `+i` in bin 6, distinguishing the forward
transform from the opposite sign.

The `core` [probe](../tests/ghidra/C674xProbe.java) runs three DSP 02-05
entries **separately** (`cpu`). Each starts with a drained pipeline,
linear addressing and zero floating-point controls. It checks the return
target, restored stack pointer and A10, and records ordered data accesses
and the whole output with eight guard bytes at each end. The harness
copies the first pass's bytes to fresh state for the second. No stock
caller links the passes here.

- **`dsp_fft_radix2` (`0x11816200`, 12 calls):** A4 points to `N` pairs
  of binary32 words (real first), B4 to the twiddles and A6 holds `N`.
  Start with one group of `N` and halve the group size each stage. Group
  `g`, numbered from zero again each stage, reads pair `(c, s)` at
  `B4 + 8g` once. Pair each lower-half value `u` with its upper-half
  partner `v`. Form `t = (c − i·s) × v`, store `u − t` in the upper
  slot, reread `u` and store `u + t` in the lower slot. Products and
  sums round separately. The only other data accesses save and reload A10.
- **`dsp_fft_bitrev` (`0x11816ac0`, 13 calls):** A4 points to the data
  and **B4 now holds `N`**. Reverse the `log2(N)` index bits and swap
  only if the reversed index is larger. The two-pair case makes no data
  accesses. A separate 16-pair test with distinct raw word tags checks
  that both words move intact, with no accesses at fixed points.
- **`dsp_fft_buf_clear` (`0x11817040`, two calls):** With nonzero fill
  and A4 pointing inside rather than at the start of the buffer, both
  runs write exactly 1,024 consecutive zero doublewords starting at
  `0x118288a0`. There are no data reads or writes beyond that span.

**Inputs and checks.** With two scratch-register seeds the probe uses
relocated 2-, 4- and 8-point synthetic inputs and mathematical twiddles.
Two extra eight-point controls per seed use the shifted impulse or change
only the sine component of twiddle 1 from 1 to −0.5. The latter changes
all bins except DC and Nyquist. A [direct DFT](../tests/dsp/fft.test.ts)
checks the [asymmetric eight-point example](../tests/dsp/fft.json)
independently of the [Python butterfly and access model](../tools/dsp_fft_model.py).

The 512- and 1024-point sizes come from static call sites (`stock-binary`).
One trial each uses synthetic complex inputs at `0x118288a0` with the
private tables at `0x1181e090` and `0x1181d090`, respectively. Entry `g`
approximates cosine and sine at `2π × reverse(g) / N`, reversing **one
fewer bit** than the data permutation. The geometric check allows `1e−6`
absolute error per component. The execution check uses the table words
themselves and requires **exact** access and result bytes. This is not a
continuation of the [CTCSS tap](#executing-fm-af-and-the-ctcss-tap).
Separate checks link both passes in the [CTCSS detector](#executing-ctcss-initialization-and-detection)
(1,024 points) and [CW zero-beat](#executing-cw-zero-beat) (512 points).
The isolated helper trials do not exercise either caller, pipeline
initialization, live samples or hardware.

### Executing RTS rounding and truncation

**The rounding wrapper splits the original input first.** Adding a signed
half in binary32 before truncating would change two useful controls. The
float just below 0.5 (`0x3effffff`) would round up to 1 instead of +0,
and the already integral 8,388,609 would become 8,388,610. The DSP `02-05`
[stock probe](../tests/ghidra/C674xProbe.java) checks both signs of those
inputs and 28 other finite magnitudes with two register seeds (`cpu`).

| Entry | A4 input and result in 120 calls per entry |
| --- | --- |
| `c6xabi_modff` `0x11816f80` | Stores the integral part as one binary32 word through B4 and returns the fraction in A4. Below unit magnitude it stores +0 and returns the original bits, even for −0 and the subnormal controls. Nonzero integers return a +0 fraction. |
| `c6xabi_roundf` `0x11816e80` | Returns the nearest integral float. Ties at ±0.5, ±1.5, ±2.5 and ±8,388,607.5 go away from zero. Zero results are +0. |
| `c6xabi_truncf` `0x118173c0` | Returns the stored float, truncating toward zero. For example, −2.5 gives −2 here and −3 in the rounding wrapper. |

Each wrapper runs together with the stock splitter in one packet schedule.
Both pass the original A4 and a pointer four bytes above the new stack
pointer in B4. Rounding reserves 24 bytes and links back to `0x11816e92`;
truncation reserves eight and links back to `0x118173cc`. The probe checks
that the store precedes the return with the fraction in A4, then the
wrapper reloads the integral word. It also checks the ordered saves and
restores (B10 and A11:A10 for rounding, B3 for truncation), the return
link, stack pointer, surrounding words and untouched `errno`.

Each pair starts with clear floating-point controls. The second call
changes the input sign on the same state, so it must overwrite the first
integral word even when both stores write +0. The second seed reverses
the sign order and moves the stack and direct output pointer. The
[stock report catalog](../data/dsp-reports.toml) routes the 57,720-byte
`rts-rounding` report from the `core` shard to the
[TypeScript checker](../tools/dsp/rts-rounding.ts), which uses the
binary32 exponent and fraction. The standalone report schedule lives in
TypeScript. The [shared Python helper](../tools/dsp_rts_rounding_model.py)
still uses exact integer ratios for linked cosine and tangent checks and
retains its [shared-vector tests](../tests/test_dsp_rts_rounding.py).
The [Node tests](../tests/dsp/rts-rounding.test.ts) pin all 360 synthetic
records to the former Python schedule and reject a missing repeated +0 store.
Independent interval checks cover the immediate neighbors of half ties and
both signs of the largest finite float. The stock trials start at the three
entries, not their callers. They do not cover infinities, NaNs, other
floating-point modes or hardware.

### Executing the RTS cosine

**`0x11813960` behaves like cosine, not sine.** In the DSP `02-05`
[packet probe](../tests/ghidra/C674xProbe.java) (`cpu`), both signed
zeros give +1 without reading the polynomial table. Both signs of the
binary32 value nearest π/2 give +0. The immediately smaller magnitude
gives a positive sample and the immediately larger one a negative sample.
The former sine label was a static inference. The [APF sine](#executing-one-cw-apf-sample)
at `0x11813dc0` is a different routine. `c6xabi_cosf` is a behavioral
name, not proof of a particular library build.

The 128 direct A4 calls use 32 finite magnitudes, both signs and two
register seeds. They include all four quadrants, the two neighbors of
six quarter-turn multiples and a multi-turn input of 4096.5 radians.
Every sign pair returns identical words. Every sample differs from host
cosine by less than 2⁻²³, but only 68 match host cosine rounded to
binary32 exactly. The [stock oracle](../tools/dsp_rts_cosine_model.py)
requires an exact packet match before checking that independent bound.

**Two reductions.** Let `x` be the magnitude and `f` round to binary32.
For nonzero trials the shifted half-turn count is
`q = f(f(x + f(π/2)) × f(1/π))`.

- For `0 < x < f(π)`, the signed polynomial argument is `f(f(π/2) − x)`.
  The predecessor of `f(π)` and `f(π)` itself both give `q = 1.5`, but
  only the latter takes the longer path.
- The 84 calls at or above `f(π)` use the nearest integer `n` to `q`.
  At `f(2π)` the tie 2.5 gives 3, not 2 as in nearest-even rounding.
  The [truncation wrapper and splitter](#executing-rts-rounding-and-truncation)
  run on **`x`**, not `q`. No call to `c6xabi_roundf` occurs in these
  trials. Subtract `(n − 0.5) × 3.140625` from the integral part, add
  the fractional part, then subtract `(n − 0.5) × f(π − 3.140625)`.
  Round each operation to binary32 and negate for odd `n`.

For signed argument `r`, the model evaluates four coefficients from
`0x118333e0` in Horner order on `z = f(r × r)`. It rounds each product
and sum separately, returning `f(r + f(r × f(z × polynomial)))`.
The probe runs truncation and its nested split in the entry schedule,
then resumes at the actual return `0x11813a04` on the same state. It
supplies no math result. Checks include both helper links, the integral
store and reload, the reduced argument, ordered table reads, restored
registers, stack guards and unchanged `errno`. The standalone
[Node checker](../tools/dsp/rts-cosine.ts) accepts only the fingerprinted
private coefficient record or a distinct [synthetic polynomial](../tests/dsp/rts-cosine.test.ts).

These are isolated inputs, not a general error bound. They do not cover
very large arguments, subnormals, nonfinite inputs, other floating-point
modes, the [fast NCO cosine](#executing-the-shared-nco-steps-and-fast-trigonometry),
linked EQ, notch or contour calculations, filter response or hardware.

## Near-data `.bss` layout (`ram-bss.tsv`, `0x11835d28`–`0x11835edf`)

All 115 genuine `B14`-relative (`DP = 0x11835d28`) near-data `.bss` scalars are mapped across `runtime.tsv`, `audio-rx.tsv`, `tx-cw-dvs.tsv`, and `data/map/DSP-02-05/ram-bss.tsv` (101 symbols):

- **TX baseband (`0x11835d28`–`0x11835d53`):** Ring index, fast/slow envelope and RMS accumulators, and ALC gain state for `dsp_tx_baseband_run`.
- **EDMA/McASP0 audio pipeline (`0x11835d54`–`0x11835d7f`):** Ping-pong RX/TX DMA pointers, IF RX/TX staging base/cursor/ready-frame pointers, IF +10 dB scale factor (`dsp_isr_if_scale_gain`), and EDMA progress counters checked by `dsp_isr_int4`.
- **RX AGC & meters (`0x11835d80`–`0x11835da3`):** AGC gain/PWM scales, attack/decay coefficients, overlapping AGC bit slices for the meter and ePWM1 compare B, cached S-meter, and TX COMP meter averaging counter.
- **Modulators, demodulators & filters (`0x11835dc4`–`0x11835edc`):** FM/SSB/CW/AM TX modulator NCO phase/shift/deviation state, RX IF filter descriptor/coefficient pointers and shift cache, IF Noise Blanker indices and thresholds, FM/AM/SSB RX demodulator state, IF & AF Manual Notch bank/crossfade state, SPI1 ISR (`dsp_isr_int7`) sample ring & ready flag, Auto Notch (DNF) LMS parameters, CW zero-beat FFT pointers, AF delay-ring and 71-tap FIR resampler handles/indices, DNR smoothing constants, CW TX ramp pointer, and `dsp_codec_spi_delay_cnt` (`0x11835ed8`).
- **Non-RAM `MVK`/`MVKH` immediate artifacts:** Five addresses reported in earlier exports of `data-refs.tsv` above `0x11834d24` (`0x11835570`, `0x1183d70a`, `0x1183ffff`, `0x80000000`, `0x80000003`) are Ghidra cross-pair artifacts from IEEE-754 float constants (such as sign-bit mask `0x80000000` and `0.01f` low-half `0xd70a`) rather than L2 RAM accesses, and are intentionally left unmapped.

## L2 `.far`/`.bss` buffers, `.cinit` tables, and `.const` data (`ram-buffers.tsv`, `ram-cinit.tsv`, `const-tables.tsv`)

After [Node setup](../CONTRIBUTING.md#setup), run
`mise run study dsp /path/to/AH065_V0205.dat --audit-cinit` to reconstruct
the initialized data in memory. The boot loader copies section 5, not its
individual tables, into L2. The C runtime then copies 152 records (12,266
bytes) to separate destinations: the 123 tables below and 29 near-data
records. Eight newly mapped extents in `ram-cinit-near.tsv` have no assigned
purpose. The audit checks both stock fingerprints and each RAM extent, and
prints counts and hashes, not the data. This `stock-binary` reconstruction
stops before module initialization; it does not model live RAM.

All genuine module state structs, audio/filter buffers, `.cinit`-initialized filter/RTS tables, and loaded `.const` tables (`0x1181d090`–`0x11833447`) are mapped:

- **`.cinit` initialized tables (`data/map/DSP-02-05/ram-cinit.tsv`, 123 rows):** Exact compiler-generated addresses and byte sizes unpacked at boot from `dsp_boot_sec5` (`0x11817400`–`0x1181aa08`), covering the 7 APF lookup tables (`0x1182b110`–`0x1182c4bb`), `c6xabi_errno` (`0x1182cfdc`), all 38 RX IF center-frequency/bandwidth/prototype/AM/FM biquad tables (`0x1182cfe0`–`0x1182db8b`), CTCSS/NB/RX-IF-post/AF-FIR/7-mode TX passband/CW TX raised-cosine and linear ramp/AF-chain/FM-demod/FM-AF/shared 81-float EQ-Contour dB (`0x118327d0`)/Scope/SSB-TX post-mix/AM-TX/TX-proc gain (`0x11832ba8`)/CW-zerobeat/DNR/SSB-demod/FM-TX pre-emphasis/shared-AF biquad tables, and TI C6000 RTS math polynomial and `dsp_exit` hook pointers (`0x11833388`–`0x11833447`).
- **Uninitialized `.far`/`.bss` buffers & module state (`data/map/DSP-02-05/ram-buffers.tsv`, 98 rows):** Grounded in `dsp_memset` sizes and module init routines (`0x11820000`–`0x1183342f`), covering Auto Notch (DNF) work/bank0/bank1/2048-float delay ring, TX/RX switch & audio sync state, EDMA RX/TX ping-pong & IF/AF staging buffers, shared 2048-float FFT buffer (`0x118288a0`), 512-float AF delay ring (`0x1182a8a0`), APF/RX-IF/CTCSS/DNR/NB/AF-FIR/TX-baseband/IF & AF Manual Notch/FM-demod/Scope/TX-proc/TX-EQ/CW-zerobeat/LCUT/HCUT/SSB-demod/FM-pre-emphasis/Contour/DVS-command-and-flash-I/O/SPI1-sample-ring/AM-demod/SSB-TX/FM-CTCSS/AM-DC-blocker state blocks.
- **Loaded `.const` tables (`data/map/DSP-02-05/const-tables.tsv`, 15 rows):** Covers all remaining referenced flash constants inside `dsp_boot_sec2..4`: [FFT twiddles](#executing-the-fft-helpers) (`0x1181d090`/`0x1181e090`), [TX CTCSS values](#executing-tx-fm-pre-emphasis-and-ctcss) (`0x1181e894`), the four-byte prefix and [RX CTCSS bin table](#executing-ctcss-initialization-and-detection) (`0x1181e95c`/`0x1181e960`), DNR smoothing table (`0x1181e9c8`), DVS NOR flash channel addresses & defaults (`0x1181ea58`/`0x1181ea78`), EDMA RX/TX templates (`0x1181ea98`/`0x1181eab8`), audio codec SPI init table (`0x1181eb04`), `c6xabi_pow10f`/`c6xabi_expf` polynomial constants (`0x1181eb98`/`0x1181ebbc`), and the TX/RX DVS switch tables (`0x1181ec0c`/`0x1181ec20`).
