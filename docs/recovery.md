# Can I reinstall stock FT-891 firmware?

**A radio that won’t start after an update isn’t necessarily bricked.** The MAIN chip has a built-in programming mode that runs independently of the firmware you replaced. Even if that firmware won’t boot, you may still be able to reinstall the original Yaesu image. The route to the front panel and DSP goes through MAIN.

## If programming fails

**If an erase or write may still be running, leave power and USB connected.** Don’t reset the radio, move the PGM switch or retry. Save the updater log and note which board was selected. A lost reply doesn’t tell you whether the board was erased.

- **Before erasing:** If power or USB is unstable, the files or board are wrong, the connection fails or you don’t have backups, stop. Don’t start a write to test a connection.
- **Once the updater is definitely idle and none of the service conditions below apply:** Follow the [Yaesu update instructions](sources.md#external-references) for the affected board and your hardware revision. Reinstalling stock requires reliable power, working programming mode and communication, and the correct verified original image. Don’t try another target, a mod or a settings reset as a rescue.
- **When to get help:** Stop and contact Yaesu or a qualified service technician if you can’t tell whether the operation finished, the board won’t enter programming mode or respond, an erase, write or verification fails, or the radio won’t boot normally. Do the same for unexpected versions, suspected hardware damage or uncertain alignment. Don’t keep cycling power or transmit with uncertain firmware or calibration.

## Before changing firmware

Keep the original Yaesu update files and two separate, verified reads of **this radio’s** saved memory (FRAM). Download both privately. A browser can lose stored data. The [backup tool](https://ft891.n1rwj.com/flash.html#backup) reads settings, memories and calibration; it doesn’t restore them. Don’t write a saved capture back blindly.

Plan for service if the update fails. If you can’t be without the radio, [try the simulator](https://ft891.n1rwj.com/simulator.html) instead. Never interrupt programming to test recovery. See the [bench checklist](bench-playbook.md#stage-1--check-programming-entry-and-stock-installation) and [FRAM backup limits](cat.md#full-fram-backup-over-enhanced-usb-cat).

## What each result establishes

| Action | What you know afterward |
| --- | --- |
| Test the programming connection | The updater got a reply before erase. A reply doesn’t identify the board, verify the switch position or installed bytes, or tell you whether a write will finish. A serial port or blank display alone tells you even less. |
| Reinstall stock firmware | Verify the write, then check a normal cold boot, versions and operation. A version number can’t distinguish same-version mods, and an additive checksum isn’t a byte comparison. Reinstalling firmware doesn’t restore settings. |
| Reset settings with Yaesu `17-01 ALL` | This clears user settings. It doesn’t reinstall firmware, undo every mod’s FRAM changes or recreate factory alignment. Follow the applicable upgrade manual and recheck operation. |
| Reset the simulator | Clear extra patches and overrides, select Stock Only and reboot to run the original code. A virtual power cycle keeps virtual settings. Neither action touches the radio. |

## Why MAIN and PANEL differ

The [experimental hosted PANEL path](panel-relay.md#interim-hosted-policy) checks the image total without an erase map or byte readback. This is not a qualified recovery method. The CLI and bundled app still block PANEL writes, including stock rollback. Never switch writers to retry an unresolved operation.

These observations apply to [December 2022 MAIN 01-10, PANEL 01-01 and DSP 02-05](../data/stock-2022-12.toml). They explain why a bad application need not prevent another update. We have no measured recovery rate after interrupted writes.

- **MAIN:** The rear PGM switch selects a direct programming path. The chip’s built-in loader is separate from the application. A bad application alone need not disable that loader.
- **[PANEL](hardware.md) (`18-03 LCD VERSION`):** The same kind of loader is on the front panel, but the PC reaches it through the running MAIN firmware. MAIN’s loader alone can’t relay the update.
- **DSP:** A different processor uses its own update procedure. The [stock MAIN update bridge](main-architecture.md) at `0x0204ea` relays the data. This isn’t evidence that an erased DSP can recover over USB.

## Evidence for the update paths

- **`manual` — silicon:** The FT-891 Technical Supplement MAIN and PANEL parts lists identify `R5F61653RN50FPV` (R5F61653R, 384 KiB). Use the [Renesas H8SX/1658R, 1658M hardware manual, REJ09B0413-0200](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual) §1.2 Table 1.3, §3.1 and §§24.8.1, 24.9.1 and 24.13, for this R variant. In SCI boot mode the on-chip boot program communicates over SCI4 separately from the user application. Transition to programming/erasure can erase the user MAT. A damaged user image need not destroy the boot program, but entry still depends on reset, mode selection, clock, supply and a working serial path.
- **`manual` — board:** Compare the Technical Supplement MAIN, PANEL and SW-B circuit diagrams (USB serial path, inter-board link and front-panel switch wiring) with [Yaesu 2212-C](sources.md#external-references) pp. 3–6 and 10–12. MAIN uses the rear PGM switch in its programming position with no normal power-key start. PANEL uses the normal switch position and the BAND + FAST power-on sequence. The keys and blank display are not evidence of a running PANEL application or a successful erase. Use the current instructions for your hardware revision.
- **`stock-binary` — routing:** MAIN has the direct PC path. For PANEL, the PC reaches MAIN SCI4; MAIN firmware must relay traffic over SCI5 to PANEL SCI4 and back. See the [MAIN bridge](main-architecture.md#panel-update-bridge) and [boot map](../data/map/MAIN-01-10/boot-reset.tsv). A working MAIN boot ROM alone does not supply that application bridge. Conversely, requiring a healthy PANEL user application would be too strong.

## Stock simulator regression (`cpu`, not `bench`)

After [decoding both stock images outside every checkout](sources.md#decoding-local-main-panel-and-dsp-images), run:

```sh
mise exec -- python -m sim.tests.verify_panel_bridge /path/to/decoded
```

[The regression](../sim/tests/verify_panel_bridge.py) checks both decoded SHA-256s. With stock MAIN and a synthetic serial peer that sends no PANEL ready frame, the boot check at `0x1366` waits about 500 ten-millisecond ticks. MAIN then sets bit 1 at `0xff204c` and runs the polling bridge at `0x26310`. The peer records each host byte and replies with a different byte, testing both directions independently of a local echo. With healthy stock PANEL, MAIN instead receives startup traffic, updates the LCD and answers normal CAT after the timeout window.

The [paced burst test](panel-relay.md#the-timing-experiment) also exercises real MAIN polling with synthetic map and memory-read replies. This is simulated application execution, **not** a model of programming pins, target boot ROM, electrical timing or flash erasure. It does not establish that a blank or partly programmed PANEL will be silent, handshake or recover. No interrupted-write test was performed.
