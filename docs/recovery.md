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
  The Renesas loader evidence doesn’t establish recovery of an erased DSP.

### Do not downgrade newer factory DSP firmware

Late-production FT-891 radios ship with a revised DSP board ([`EDSP-UNIT` rev 5](hardware.md#dsp-unit-hardware-revisions)) and factory DSP firmware newer than `V02-05` (such as factory **DSP `V02-08`** on 2026 Lot 20 units), which is newer than Yaesu’s latest public December 2022 download (`AH065_V0205.dat`, DSP `V02-05`).

- **Why `V02-05` is incompatible with `V02-06`–`V02-08+` boards:** Earlier DSP boards (`DSP V02-05`) use a Cirrus Logic `CS4270` audio codec, whereas `EDSP-UNIT` rev 5 replaces it with a TI `TLV320AIC3204` (plus a Macronix `MX29GL640EBXEI-70G` NOR flash) on the same `TMS320C6746` processor. `DSP V02-05` never configures the `TLV320AIC3204`, so codec audio clocks stay off and DSP startup stalls before answering MAIN’s UART0 handshake (see [EDSP-UNIT rev 5 analysis](dsp.md#edsp-unit-rev-5-hardware-revision-tlv320aic3204-and-mx29gl640ebxei-70g)).
- **Never flash DSP `V02-05` onto a factory `V02-06+` radio (e.g., `V02-08`)** — neither via this Web Flasher nor via Yaesu’s December 2022 updater.
- **What happens if downgraded:** The radio boots to the operating screen with front-panel buttons, VFO dial, S-meter, and RX/TX locked (waiting on the DSP startup handshake). Re-flashing Yaesu’s December 2022 package reproduces the exact same locked state because it also writes DSP `V02-05`.
- **Recovery:** `DSP WRITE MODE` (`F + C + PWR/LOCK`) remains reachable, so recovery requires obtaining the newer factory DSP image (e.g., **DSP `V02-08`**) directly from Yaesu Technical Support.
- **What stays safe:** Standard **MAIN + PANEL** mods never touch DSP, and operator confirmation shows that **MAIN-only builds flash and run normally alongside untouched factory `DSP V02-08`**. The Web Flasher disables flashing on any board that has no mod, update, or revert to apply, omits unneeded and downgrade-blocked boards from offline ZIP downloads, reads board versions during Step 2 **Connect & Verify**, and hard-blocks any board (`MAIN`, `PANEL`, or `DSP`) where the radio reports a newer version than the loaded image. **My Firmware** (`decoder.html`) and **Button Presets** (`presets.html`) also warn when a connected radio reports newer factory firmware, and remember that warning in this browser across reloads.

### What the Web Flasher checks

The Web Flasher starts in **Dry Run**. For a write, use **Connect & Verify**
in normal mode before setup so the installer checks both the port and installed
board versions (`VERAH065H;`). Any board where the radio reports a newer version
than the loaded image (`MAIN`, `PANEL`, or `DSP`) is hard-blocked from live
flashing and single-board/ZIP download. Live **DSP** writes require a live CAT
version read outside Lab Mode (`?lab=1`) so DSP cannot be downgraded blindly.
Uninspected `MAIN` and `PANEL` writes (and Lab-Mode `DSP` recovery) require an
explicit confirmation that Menu `18-01 MAIN`, `18-03 LCD`, or `18-02 DSP` was
at or below the bundled stock version. Keep the same tab, USB connection
and CAT rate. If the page reloaded in programming mode, [skipping CAT for one
attempt](bench-playbook.md#what-survives-a-web-flasher-reload) does not
verify the port or resume an interrupted write. Check the physical radio,
board and image digest before confirming each attempt.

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

**MAIN wiring (`manual`).** Compare MAIN-10 and DSP-3 (lot 11 onward)
with Renesas pp. 15–16. On MAIN, S1002 selects programming mode and the
USB serial chip Q1015 connects to Q1022. PH6 (pin 60) is `PON`. PI7 (pin 71)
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

[The regression](../sim/tests/verify_panel_bridge.py) verifies both decoded
SHA-256s. To reproduce it with [local stock images](sources.md#decoding-local-main-panel-and-dsp-images):

```sh
mise exec -- python -m sim.tests.verify_panel_bridge /path/to/decoded
```
