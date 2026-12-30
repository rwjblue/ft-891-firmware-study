# Can I reinstall stock FT-891 firmware?

**MAIN may still accept stock firmware even if the radio won’t start.** A failed check means the result is unverified. It doesn’t by itself prove the firmware is gone. We haven’t demonstrated recovery from an interrupted write.

## If programming fails

**If an erase or write may still be running, leave power and USB connected.** Don’t reset the radio, move the PGM switch or retry. Save the updater log and note which board was selected. A lost reply doesn’t tell you whether the board was erased.

- **Before erasing:** If power or USB is unstable, the files or board are wrong, the connection fails or you don’t have backups, stop. Don’t start a write to test a connection.
- **Once the updater is definitely idle and none of the service conditions below apply:** Follow the [Yaesu update instructions](sources.md#external-references) for the affected board and your hardware revision. Reinstalling stock requires reliable power, working programming mode and communication, and the correct verified original image. Don’t try another target, a mod or a settings reset as a rescue.
- **When to get help:** Stop and contact Yaesu or a qualified service technician if you can’t tell whether the operation finished, the board won’t enter programming mode or respond, an erase, write or verification fails, or the radio won’t boot normally. Do the same for unexpected versions, suspected hardware damage or uncertain alignment. Don’t keep cycling power or transmit with uncertain firmware or calibration.

## Before changing firmware

**Patch SHA-256 mismatch during preparation?** The downloaded patch doesn’t match the catalog. If no write is in progress, reload the page and prepare the same selection again. Don’t clear site data or backups. If the mismatch persists, stop and report the mod name and error.

Keep the original Yaesu update files and two separate, verified reads of **this radio’s** saved memory (FRAM). Download both privately. A browser can lose stored data. The [backup tool](https://ft891.n1rwj.com/flash.html#backup) reads settings, memories and calibration; it doesn’t restore them. Don’t write a saved capture back blindly.

Plan for service if the update fails. If you can’t be without the radio, [try the simulator](https://ft891.n1rwj.com/simulator.html) instead. Never interrupt programming to test recovery. See the [bench checklist](bench-playbook.md#stage-1--check-programming-entry-and-stock-installation) and [FRAM backup limits](cat.md#full-fram-backup-over-enhanced-usb-cat).

## What each result establishes

| Action | What you know afterward |
| --- | --- |
| Test the programming connection | The updater got a reply before erase. A reply doesn’t identify the board, verify the switch position or installed bytes, or tell you whether a write will finish. A serial port or blank display alone tells you even less. |
| Reinstall stock firmware | Reinstalling firmware doesn’t restore settings or calibration. A verified write still needs a normal cold boot and a check of versions and operation. Same-version mods can show the stock version. |
| Reset settings with Yaesu `17-01 ALL` | This clears user settings. It doesn’t reinstall firmware, undo every mod’s FRAM changes or recreate factory alignment. Follow the applicable upgrade manual and recheck operation. |
| Reset the simulator | Clear extra patches and overrides, select Stock Only and reboot to run the original code. A virtual power cycle keeps virtual settings. Neither action touches the radio. |

Two `bench` examples with modified MAIN show why the point of failure matters. In the
[original MAIN write](main-sum.md#the-original-main-write), the host checked
the wrong total. An independent readback matched every byte. In a
[native PANEL inquiry](panel-relay.md#two-observations-not-two-byte-counts),
the host received only 32 of 117 expected bytes. The test stopped
**before** erase or writing. The count alone can’t tell us why the reply was short.

## Why MAIN and PANEL differ

The **loader** is the program that accepts an update. The **application**
is the program you normally use. The two [Renesas processors](hardware.md#which-chip-runs-each-program)
each have their own built-in loader. What differs is how the PC reaches it.

- **MAIN:** The rear PGM switch selects a direct path from the PC to MAIN’s
  loader. The MAIN application doesn’t have to start. Power, clock, reset,
  mode selection and serial communication still have to work.
- **PANEL:** Hardware can select the front panel’s loader at reset, in
  principle even if the PANEL application is damaged. But the panel needs
  power and the right reset and key signals. The **MAIN application** must
  also start far enough to forward traffic in both directions. MAIN’s own
  loader can’t do that. Restoring stock MAIN could restore forwarding,
  not repair PANEL or guarantee that long replies will get through.
- **DSP:** This is a different chip with its own update procedure and a
  [separate bridge in MAIN](main-dsp-protocol.md#cw-keyer-break-in-and-sidetone-datamapmain-01-10cw-keyertsv) at `0x0204ea`.
  The Renesas loader evidence doesn’t establish recovery of an erased DSP; see the
  [DSP recovery and risk matrix](#dsp-tms320c6746-recovery-and-risk-matrix) below.

### Do not downgrade newer factory DSP firmware

Late-production FT-891 radios ship with a revised DSP board ([`EDSP-UNIT` rev 5](hardware.md#dsp-unit-hardware-revisions)) and factory DSP firmware newer than `V02-05` (such as factory **DSP `V02-06`** or **`V02-08`** on 2026 Lot 20 units), which is newer than Yaesu’s latest public December 2022 download (`AH065_V0205.dat`, DSP `V02-05`).

- **How to check your radio before flashing DSP:** With the radio powered on in normal mode, **long-press `F`** to open the Menu list and scroll to **`18-02 DSP VERSION`** (or run Step 2 **Connect & Verify** in the Web Flasher over Enhanced USB CAT).
- **Which radios are safe vs. affected:**
  - **Safe for `V02-05` DSP mods or updates:** Menu `18-02` reports **`V02-05` or older** (earlier `EDSP-UNIT` boards with the Cirrus Logic `CS4270` audio codec).
  - **Do NOT flash `V02-05` DSP:** Menu `18-02` reports **`V02-06`, `V02-08`, or newer** (late-production `EDSP-UNIT` rev 5 boards that replace the `CS4270` with a TI `TLV320AIC3204` codec and Macronix `MX29GL640EBXEI-70G` NOR flash on the same `TMS320C6746` processor). `DSP V02-05` never configures the `TLV320AIC3204`, so codec audio clocks stay off and DSP startup stalls before answering MAIN’s UART0 handshake (see [EDSP-UNIT rev 5 analysis](dsp.md#edsp-unit-rev-5-hardware-revision-tlv320aic3204-and-mx29gl640ebxei-70g)). Never flash `V02-05` onto a factory `V02-06+` radio — neither via this Web Flasher nor via Yaesu’s December 2022 updater.
- **What happens if downgraded:** The radio boots to the operating screen with front-panel buttons, VFO dial, S-meter, and RX/TX locked (waiting on the DSP startup handshake). Re-flashing Yaesu’s December 2022 package reproduces the exact same locked state because it also writes DSP `V02-05`.
- **Why MAIN + PANEL mods stay completely safe:** Standard **MAIN + PANEL** mods never touch DSP, and operator confirmation shows that **MAIN + PANEL builds flash and run normally alongside untouched factory `DSP V02-08`**. The Web Flasher disables flashing on any board that has no mod, update, or revert to apply, omits unneeded and downgrade-blocked boards from offline ZIP downloads, reads board versions during Step 2 **Connect & Verify**, and hard-blocks any board (`MAIN`, `PANEL`, or `DSP`) where the radio reports a newer version than the loaded image. **My Firmware** (`decoder.html`) and **Button Presets** (`presets.html`) also warn when a connected radio reports newer factory firmware, and remember that warning in this browser across reloads.
- **How to recover if accidentally downgraded:** `DSP WRITE MODE` (`F + C + PWR/LOCK` with rear `PGM` RIGHT) remains reachable, so recovery does not require hardware repair — contact **Yaesu Technical Support** with your radio’s serial number and lot to request the matching factory DSP `.dat` image (e.g., **DSP `V02-08`**), then flash that factory image in `DSP WRITE MODE`.

### What the Web Flasher checks

The Web Flasher starts in **Dry Run**. For a write, use **Connect & Verify**
in normal mode before setup so the installer checks both the port and installed
board versions (`VERAH065H;`). Any board where the radio reports a newer version
than the loaded image (`MAIN`, `PANEL`, or `DSP`, such as factory `DSP V02-06`
or `V02-08`) is **hard-blocked** from live flashing and single-board/ZIP
download and cannot be bypassed. If this browser previously saw a newer factory
DSP and has not yet verified the current radio over CAT, normal-mode CAT
verification remains required unless you explicitly dismiss the newer-radio
reminder for a different radio. When a radio is already in programming mode
(including `DSP WRITE MODE`) and no newer factory DSP was detected, uninspected
writes require explicitly skipping CAT and confirming that Menu `18-01 MAIN`,
`18-03 LCD`, or `18-02 DSP` is at or below the bundled December 2022 base
version (`V01-10` / `V01-01` / `V02-05`). Keep the same tab, USB connection and
CAT rate. If a pre-write port open or sync attempt fails before any erase or
write bytes are sent, your verified board versions stay saved so you can retry
without leaving programming mode. If the page reloaded in programming mode,
[skipping CAT for one attempt](bench-playbook.md#what-survives-a-web-flasher-reload)
does not verify the port or resume an interrupted write. Check the physical
radio, board and image digest before confirming each attempt.

**MAIN** requires the erase map, the expected
checksum and a byte-for-byte readback. The [experimental hosted PANEL path](panel-relay.md#interim-hosted-policy)
uses short inquiries from the start, not as a fallback. A PANEL write
requires all acknowledgments and the
expected checksum, but no erase map or byte readback. Two errors can cancel
out in a sum. This is not a relay fix or a qualified recovery method. The
CLI and bundled app still block PANEL writes, including stock rollback.
Never switch writers to retry an unresolved operation.

A [buffered MAIN relay prototype](https://github.com/rwjblue/ft-891-firmware-study/issues/215#issuecomment-7659801137)
passed the map and full byte comparison with synthetic traffic in simulation.
New modified MAIN images include a [buffered relay](panel-relay-build.md).
A [reported paired install](bench-2026-12-12.md) is not a recovery test.
Full PANEL verification on hardware remains open in
[#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215).

## DSP (`TMS320C6746`) recovery and risk matrix

For a well-behaved DSP application that never writes to `EMIFA` NOR flash, stays within the app partition size, and matches the board’s hardware revision (`18-02 == 02-05`), a working MAIN + PANEL pair is **expected** to remain able to re-enter `DSP WRITE MODE` because hardware `DRST` (`PI7`) resets the `TMS320C6746` unconditionally per TI documentation (`manual`, `stock-binary`). That recovery path is an inference from datasheet reset behavior and static MAIN firmware — not an end-to-end bench recovery test of hung DSP apps — and architecturally DSP recovery does **not** carry the same immutable mask-ROM guarantee as MAIN and PANEL.

### How DSP flashing and recovery work

- **Entry (`F + C + PWR/LOCK`) and PANEL display (`stock-binary`):** On cold boot (`0x0007c8` → `0x000992`), `MAIN-01-10` `boot_panel_key_mode_check` (`0x001366`) waits up to 500 10-ms ticks (~5 s) for PANEL’s `0xf0` startup frame and debounced key matrix (`0x00d014`), matches `[F]+[C]` (chord index `3`), sets `boot_update_bridge_flags |= 0x80` (`0xff204c`), and enters `dsp_firmware_passthrough_bridge` (`0x0204ea`). Inside `0x0204ea`, MAIN initializes `SCI5` TX-only (`0x02072a`) and transmits `0x5a` three times (`0x02066e`) without waiting for a PANEL reply; `PANEL-01-01` (`0x0089da` → `0x008e30`) draws steady `DSP WRITE MODE` (`0x00240a`) after two `0x5a` bytes.
- **`PI6 = 0` (`UPDATE`) boot-select hold and double `DRST` (`PI7`) reset pulse (`stock-binary`, `manual`):** `0x0204ea` sets `PI7 = 1`, holds `PI6 = 0` for the entire session (unlike normal boot `0x000992`, which pulses `PI7` once without clearing `PI6`), pulses `PI7` low twice, waits 70 watchdog-serviced delay steps (`0x46` × `0x000a34`), then clears `SCI2` error flags and enables `SCI2` RX. In `EH065H90D` (`MAIN-10` PDF p. 37, `DSP-3` PDF p. 83, `manual`), `PI7` (`Q1022` pin 71) is confirmed as `DRST` to DSP via pin 7 of `J1014`/`J6001`, and `PI6` (`Q1022` pin 70) is confirmed as `UPDATE` via `J1014`/`J6001` pin 13 and `R6034` (`33 Ω`, `CN_#UPDATE`) to `Q6007` (`TMS320C6746`) ball `A2` (`PRU0_R31[18]` / `GP0[10]`), confirming the GPIO strap sampled by Yaesu’s Secondary Bootloader (SBL). On the `TMS320C6746` (`manual`, `SPRS591F` / `SPRUH80C`), asserting external `RESET` unconditionally overrides CPU hangs, `IDLE` with `CSR.GIE = 0`, `PDCCMD.MEGPD = 1` static megamodule power-down, misconfigured `PLLC0`/`PLLC1`, and stalled McASP0/EDMA/codec paths, re-latching `BOOT[7:0]` and starting TI’s on-chip ROM bootloader.
- **`SCI4` (8N2 host) ↔ `SCI2` (8N1 DSP) bridge framing (`stock-binary`, `manual`):** `0x0204ea` runs the same unbuffered 1-byte polled loop as the [PANEL bridge](panel-relay.md) (`0x026310`) at exact 38,400 baud (`BRR = 0x11` at 22.1184 MHz PCLK). Because `SCI4` (`0x0206a4`, PC USB) uses **8N2** (11 bit-times = 286.5 µs/byte) while `SCI2` (`0x01f214`, DSP UART0) uses **8N1** (10 bit-times = 260.4 µs/byte), host → DSP output drains **10% faster than input (+26 µs/byte)**. That margin prevents [#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215)-style overruns across continuous 1,024-byte upload blocks **as long as the host transmits 8N2** (sending 8N1 removes the margin and risks `SCI4` `ORER`). In the reverse direction (`SCI2` 8N1 → `SCI4` 8N2), the same 10-bit-in / 11-bit-out overrun hazard exists; it stays harmless only because the SBL emits single-byte `0x06` ACKs, so stock `0x0204ea` cannot relay sustained multi-byte replies without buffering.
- **Active `power_button_task` and `IRQ2` during write (`stock-binary`):** MAIN services its watchdog (`0x02c888`) throughout `0x0204ea`, while keeping global interrupts enabled for `TGI0A` (`0x2c77c`). `power_button_task` (`0x000fc2`) runs on every loop iteration — holding the front-panel power button (`Port 1 bit 3`) for ~1 s shuts down `PON` mid-flash — and `vector_irq2` (`0x001102`) remains armed, so any DC power dip on `Port 1 bit 2` immediately flushes FRAM, zeroes `SCI2`/`SCI4`/`PI` (asserting `DRST` low), and drops `PON`.
- **Blinking `DSP WRITE MODE` (`0x55`) is a permanent SCI error halt (`stock-binary`):** Any single `ORER`, `FER`, or `PER` receive error on `SCI4` or `SCI2` exits the relay loop permanently, sends `0x55` to PANEL (`0x002446` → `0x007ec8`, which blinks `DSP WRITE MODE`), sets `boot_update_bridge_flags |= 0x40`, and spins without resuming forwarding. A full power cycle is required to retry.

### Why DSP recovery has a fundamental gap compared to MAIN and PANEL

- **Immutable mask-ROM vs. mutable external NOR SBL (`manual`, `stock-binary`):** MAIN and PANEL (`R5F61653R`) enter an **immutable silicon mask-ROM bootloader** via hardware mode selection (`PGM` switch / `Q7002` flip-flop) that user firmware cannot overwrite. The `TMS320C6746` instead boots from **external parallel NOR flash on `EMIFA CS2` (`0x60000000`)**, where Yaesu stores its mutable SBL.
- **Shared NOR chip with DVS voice memories and `UNPROVEN` `WP#` wiring (`stock-binary`, `cpu`, `manual`, `UNPROVEN`):** Stock `DSP 02-05` (`dsp_main`, `0x11815000`) enables 16-bit read/write `EMIFA CS2` (`0x68000004 = 0x80`, `0x68000010 = 0x10128091`) and runs JEDEC Sector Erase (`0x80`/`0x30`) and 16-word Write Buffer (`0x25`/`0x29`) commands on the **same NOR chip** for [DVS voice memories](dsp.md#tx-audio-chain-cw-keying-and-dvs-emifa-nor-voice-memory-tx-cw-dvstsv) (`0x60180000`–`0x603fffff`). No C6746 MPU restricts writes to `0x60000000`, and whether Yaesu strapped the NOR flash `WP#` pin low (which hardware-locks bottom boot sectors such as `SA0`–`SA1` = 16 KiB on `MX29GL640EB` / `S29GL064N` Model 04, `manual`) or high is **`UNPROVEN`**.
- **No readback or checksum confirmation in the `0x07`/`0x06` protocol (`upstream`, `UNPROVEN`):** The host sends `0x07` sync and zero-padded 1,024-byte blocks at 38,400 baud 8N2, waiting up to 3,000 ms for each single-byte `0x06` ACK (`fventuri/891flash`). Unlike Renesas `0x4B`/`0x52`, there is **no** completion-checksum query, **no** byte readback, and **no** SBL version inquiry. Whether the SBL buffers the full `.dat` in L2 SRAM before erasing or erases/programs sectors incrementally during transfer is **`UNPROVEN`** until the SBL image is inspected.
- **True permanent brick if `0x60000000` is erased or corrupted (`manual`, `UNPROVEN`):** If the SBL in NOR flash is ever erased or overwritten, neither MAIN, PANEL, nor USB can recover the DSP. `EDSP-UNIT` rev 5 has no populated 14-pin JTAG header ([#688](https://github.com/rwjblue/ft-891-firmware-study/issues/688)), both the `TMS320C6746` and NOR flash (`48-LFBGA`) are fine-pitch BGA packages, `BOOT[7:0]` strap-resistor and JTAG test-point accessibility is **`UNPROVEN`**, and no clean SBL image backup is held — leaving only Yaesu factory service or BGA rework.

### DSP failure and recovery matrix

| Mode | Failure scenario | MAIN + PANEL recovery? | Evidence and root cause |
| --- | --- | --- | --- |
| **1** | **DSP app hang or crash** (infinite loop, `IDLE` + `GIE=0`, `PDCCMD.MEGPD=1`, bad `PLLC0`, hung McASP0/EDMA/codec; zero `EMIFA` writes) | **Expected (inferred; not end-to-end bench-tested)** | `manual`, `stock-binary` (recovery inferred, not bench-tested for `IDLE`/`PDCCMD`/`PLLC0` faults): `0x0204ea` holds `PI6 = 0` and double-pulses hardware `DRST` (`PI7`), and per `SPRS591F`/`SPRUH80C` C6746 hardware `RESET` overrides CPU, PDC, PLL, and peripheral states to restart TI ROM → intact NOR SBL. Separately, [#675](https://github.com/rwjblue/ft-891-firmware-study/issues/675) (`bench`) observed `DSP WRITE MODE` staying reachable after an incompatible `V02-05` codec-stall downgrade on a rev-5 unit, which does not prove end-to-end recovery after arbitrary app hangs. |
| **2** | **Wrong hardware revision** (`V02-05` flashed onto rev-5 `V02-06`/`V02-08+` radio) | **Bootloader intact; soft-locked without Yaesu `V02-06+` `.dat`** | `stock-binary`, `manual`, `bench` ([#675](https://github.com/rwjblue/ft-891-firmware-study/issues/675); rev-5 hardware in [#688](https://github.com/rwjblue/ft-891-firmware-study/issues/688)): `V02-05` drives `CS4270` registers and leaves rev-5 `TLV320AIC3204` clocks off, stalling `dsp_mcasp0_edma_start` before UART0. `DSP WRITE MODE` remains reachable, but public December 2022 `V02-05` only reproduces the lockup; recovery requires a matching newer `.dat` from Yaesu Technical Support. |
| **3** | **Bad L2 boot table, corrupt `.dat`, or oversized `.dat` (> 128 KiB / 2 sectors)** | **Corrupt header/checksum: blocked pre-flash. Bad L2 target or oversized `.dat`: unguarded risk (`UNPROVEN`)** | `stock-binary`, `upstream`: `validateDSP()` checks length, byte checksum, and zero terminator, but does not enforce a max-size cap or L2 address bounds. Stock `AH065_V0205.dat` is `124,260 B` (`124,928 B` padded — `6,144 B` below 128 KiB); an oversized `.dat` or out-of-range section could overflow an SBL buffer or overwrite beyond the app partition into DVS (`0x60180000`) or worse. |
| **4** | **Truncated upload, mid-flash interruption, or SCI bridge error** (USB unplug, WebSerial crash, `0x55` blinking `DSP WRITE MODE`, `IRQ2` DC dip, or power-button hold) | **Likely yes after power cycle, but `UNPROVEN`** | `stock-binary`, `UNPROVEN`: If the SBL occupies separate bottom sectors (`0x60000000`–`0x6000ffff`) and erases only an app partition, an interrupted write leaves the SBL bootable. Never bench-tested; SBL layout, RAM-buffering vs. streaming erase, and `WP#` wiring remain `UNPROVEN`. |
| **5** | **Accidental DVS or `EMIFA CS2` write/erase to `0x60000000` SBL** | **No — permanent brick risk (no consumer hardware escape hatch)** | `stock-binary`, `manual`, `UNPROVEN`: `dsp_main` enables R/W `EMIFA CS2`, and DVS (`0x1180ac34`/`0x1180ab28`/`0x1180aa78`) runs JEDEC erase/program cycles on `0x60180000`–`0x603fffff`. A corrupted DVS pointer (`0x1183330c` → `0x60000000`) or rogue CS2 write sequence can erase the SBL if `WP#` is not tied low (`UNPROVEN`). With BGA packages, no populated JTAG header on rev 5, and `UNPROVEN` `BOOT[7:0]` strap access, recovery requires Yaesu service or BGA rework. |
| **6** | **MAIN or PANEL unavailable** (dead MAIN or silent PANEL blocking `F + C + PWR/LOCK`) | **Recoverable via MAIN `PGM` first** | `manual`, `stock-binary`: Stock MAIN `0x001366` times out after ~5 s of PANEL silence into the PANEL bridge (`0x026310`) rather than `0x0204ea`. Because MAIN has an immutable mask-ROM loader on the rear `PGM` switch, restoring MAIN (and PANEL via MAIN) restores normal DSP entry — and inside `0x0204ea`, MAIN sends `0x5a` TX-only without waiting for a PANEL reply. |

### Safe DSP patching invariants and guardrails

Every custom DSP patch and flashing tool targeting `DSP 02-05` must enforce these invariants before touching hardware:

- **Mandatory `[0x11802000, 0x11840000)` L2 write range:** Every boot-table section `[addr, addr + size)` must be 4-byte aligned, non-overlapping, strictly inside internal L2 SRAM, and outside `l2_unloaded_low` (`0x11800000`–`0x11801fff`) unless SBL inspection proves otherwise (`stock-binary`).
- **Strict `<= 131,072 B` (128 KiB / 2-sector) `.dat` ceiling:** Stock `AH065_V0205.dat` is `124,260 B` (`124,928 B` padded to 122 × 1,024-byte blocks), leaving `6,144 B` below two 64 KiB NOR sectors. Enforce `<= 131,072 B` until the SBL image proves the exact app partition ceiling (`stock-binary`, `UNPROVEN`).
- **Zero `EMIFA` (`0x60000000`–`0x68ffffff`) writes:** Reject any custom DSP patch or code cave containing store instructions (`STB`/`STH`/`STW`/`STDW`) capable of targeting `EMIFA CS2` NOR flash (`0x60000000`–`0x67ffffff`) or `EMIFA` control registers (`0x68000000`–`0x68ffffff`), verified both statically and in C674x simulation.
- **Never invoke DVS NOR flash writers from unrelated patches:** Do not call or branch into `dsp_dvs_flash_erase` (`0x1180ac34`), `dsp_dvs_record_append` (`0x1180ab28`), or `dsp_dvs_record_flush` (`0x1180aa78`), and do not mutate `dsp_dvs_state` (`0x11833300`–`0x11833327`, especially its NOR flash pointer at `0x1183330c`).
- **Keep hardware-revision and 8N2 framing guards enforced:** Require confirmed `18-02 <= 02-05` before live `V02-05` DSP writes (never flash `V02-05` onto `V02-06`/`V02-08+` rev-5 boards) and keep **38,400 baud 8N2** on every host flasher so `SCI4 → SCI2` retains its 10% drain headroom.

## Evidence for the update paths

These findings concern [December 2022 MAIN 01-10, PANEL 01-01 and DSP 02-05](../data/stock-2022-12.toml).

**Yaesu’s instructions (`manual`).** The [Firmware Update Manual, 2212-C](https://www.yaesu.com/FileLibraryF/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891_Firmware_Ver_Up_Manual_ENG_2212-C.pdf#page=4)
distinguishes MAIN (pp. 4–6, PGM in the programming position, no power-key
start) from PANEL (pp. 10–12, normal switch position, BAND + FAST at
power-on) and DSP (pp. 7–9, F + C at power-on). A blank display doesn’t
confirm which program is running.

**Chip behavior (`manual`).** For the R5F61653R, [Renesas REJ09B0413-0200](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual#page=1068),
Table 24.5 (p. 1036) and §24.8.1 specify serial boot at reset with
`EMLE=0`, `MD2:MD1:MD0=0:1:0` and `PM2=0`. The chip starts its own
program on serial channel SCI4. [Section 24.13](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual#page=1103)
separates inquiries from the transition to programming, which erases user
flash. That flash isn’t the built-in loader.

**How the keys select a mode (schematic inference, `manual`).** In Yaesu’s
*FT-891 Technical Supplement* EH065H90D (2017), follow SW-B-1 to PANEL-1:

1. Pressing the switches beside POWER (S8101 and S8102) pulls `KEY(BU)`
   and `KEY(BD)` low. These are PF4 and PF3 on PANEL. The schematic uses band
   up/down labels; the [Operating Manual](https://www.yaesu.com/FileLibraryF/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_OM_ENG_EH065H201_1611A-BO-2.pdf#page=19),
   printed pp. 17–18, shows FAST and BAND in those positions.
2. Either released key can hold the data input of Q7002 high through
   D7001. With both pressed, R7016 pulls it low. Q7002 is a [TC7W74FU D flip-flop](https://toshiba.semicon-storage.com/info/TC7W74FU_datasheet_en_20141118.pdf?did=20219&prodName=TC7W74FU):
   it captures that level on the rising edge of the reset signal `LRES`.
3. Its Q output feeds Q7004’s MD0, MD2 and PM2 through R7028, R7038 and
   R7040 respectively. MD1 is tied high. A low Q gives the serial boot
   pattern above, assuming EMLE is low at reset. This circuit doesn’t need a key
   scan by PANEL firmware. We haven’t measured the mode pins or reset timing.

**MAIN wiring (`manual`).** Compare MAIN-10 (PDF p. 37) and DSP-3 (PDF p. 83, lot 11 onward)
with Renesas `REJ09B0413-0200` Table 1.3 (pp. 15–16 / PDF pp. 47–48). On MAIN, S1002 selects programming mode and the
USB serial chip Q1015 connects to Q1022. PH6 (pin 60) is `PON`. PI6 (pin 70)
is `UPDATE` via pin 13 of J1014/J6001 and `R6034` (`33 Ω`, `CN_#UPDATE`) to
Q6007 ball `A2` (`PRU0_R31[18]`/`GP0[10]`). PI7 (pin 71)
is `DRST` to DSP via pin 7 of J1014 and J6001. This is not evidence
that MAIN directly resets PANEL.

**MAIN firmware (`stock-binary`).** During [power-up](main-architecture.md#main--panel-serial-link-and-screen-builders-panel-linktsv-panel-screenstsv),
MAIN sets Port H bit 6, initializes SCI5 and pulses Port I bit 7
(`0x00992`). The [PANEL bridge](main-architecture.md#panel-update-bridge)
relays bytes between MAIN SCI4 on the PC side and MAIN SCI5 on the
PANEL side. PANEL’s loader uses its own SCI4.

## Stock simulator regression (`cpu`, not `bench`)

With no ready frame from a synthetic panel, stock MAIN’s boot check
(`0x1366`) waited about **five simulated seconds** (500 ten-millisecond
ticks). MAIN then set bit 1 at `0xff204c` and
entered the bridge at `0x26310`. The peer returned a different byte for
each request, confirming traffic in both directions. With stock PANEL,
MAIN received startup traffic instead, PANEL drew the display and MAIN
answered CAT.

A damaged PANEL may send noise or misleading frames rather than stay
silent. The simulated interval tells you nothing about when a real updater
is idle. Neither this test nor the [paced burst test](panel-relay.md#the-timing-experiment) simulates the
loader, mode pins, electrical timing or flash erasure.

[The regression](../sim/tests/verify-panel-bridge.ts) verifies both decoded
SHA-256s. To reproduce it with [local stock images](sources.md#decoding-local-main-panel-and-dsp-images):

```sh
mise exec -- node sim/tests/verify-panel-bridge.ts /path/to/decoded
```
