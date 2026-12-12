# Can I reinstall stock FT-891 firmware?

**Sometimes.** Keep the matching unmodified images, two verified same-unit FRAM captures and a service plan before considering a write. If losing the radio until it can be serviced is unacceptable, stay in the simulator. Never interrupt programming to test recovery.

## What each result establishes

| Operation | What it tells you | What it cannot do |
| --- | --- | --- |
| Simulator reset | Clear custom overrides and extra patches, select Stock Only and reboot the virtual radio. Power Cycle alone keeps virtual FRAM. | The simulator has no physical radio connection. It neither tests programming entry nor repairs hardware. |
| Read-only updater handshake | The selected path responded at that moment, before the erase transition. | It doesn't prove the switch position, board identity, installed bytes or ability to erase, finish writing or recover later. A blank display or a serial port alone proves even less. |
| Successful stock reinstall | The correct board accepted the matching unmodified image, verification passed, and a normal cold boot, version checks and functional checks succeeded. | A version string alone can't distinguish same-version patches. A matching additive sum isn't a byte comparison. Rewriting MCU flash does not roll back external FRAM. |
| Yaesu `17-01 ALL` | The post-update settings reset clears user configuration. Follow the applicable upgrade manual and recheck operation. | It doesn't rewrite firmware, recover old settings, undo every patch-specific FRAM change or reconstruct factory alignment. |

See the [bench preflight](bench-playbook.md#stage-1--check-programming-entry-and-stock-installation) and [FRAM backup limits](cat.md#full-fram-backup-over-enhanced-usb-cat). A backup is not permission to write settings blindly. Keep it private and tied to the original unit.

## If programming fails

- **Before erase:** stop if power or USB is unstable, entry indications or board selection are uncertain, files don't match, the handshake fails or backups are missing. Don't start a write to diagnose a connection.
- **During or after erase:** once the erase transition is sent, a lost reply does not mean nothing happened. Power loss or a broken link can leave no runnable application. Keep power and USB stable; don't reset, move switches, unplug or retry while an operation may still be active. Preserve the updater's status and identify the affected board.
- **Once definitely idle:** use only the applicable Yaesu instructions for that board. A stock reinstall is an option only with intact hardware, reliable power, working programming entry and communication, and the verified original image. If MAIN is suspect, establish a working MAIN before relying on it for PANEL. Do not try a different target, a patch or a settings reset as a rescue.
- **Stop and seek Yaesu or qualified service** if the operation's state is unclear, the documented entry or handshake cannot be established, erase/write/verification fails, the radio won't boot normally, versions disagree, or alignment or hardware damage is suspected. Don't keep cycling power or transmit with uncertain firmware or calibration.

## Why MAIN and PANEL differ

Evidence applies to [December 2022 MAIN 01-10 and PANEL/LCD 01-01](../data/stock-2022-12.toml) only. DSP uses a different update path.

- **`manual` — silicon:** The FT-891 Technical Supplement MAIN and PANEL parts lists identify `R5F61653RN50FPV` (R5F61653R, 384 KiB). Use the [Renesas H8SX/1658R, 1658M hardware manual, REJ09B0413-0200](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual) §24, especially §§24.8.1 and 24.13, for this R variant. In SCI boot mode the on-chip boot program communicates over SCI4 separately from the user application. Transition to programming/erasure can erase the user MAT. A damaged user image need not destroy the boot program, but entry still depends on reset, mode selection, clock, supply and a working serial path.
- **`manual` — board:** Compare the Technical Supplement MAIN, PANEL and SW-B circuit diagrams (USB serial path, inter-board link and front-panel switch wiring) with [Yaesu 2212-C](sources.md#external-references) pp. 3–6 and 10–12. MAIN uses the rear PGM switch in its programming position with no normal power-key start. PANEL uses the normal switch position and the BAND + FAST power-on sequence. The keys and blank display are not evidence of a running PANEL application or a successful erase. Use the current instructions for your hardware revision.
- **`stock-binary` — routing:** MAIN has the direct PC path. For PANEL, the PC reaches MAIN SCI4; MAIN firmware must relay traffic over SCI5 to PANEL SCI4 and back. See the [MAIN bridge](main-architecture.md#panel-update-bridge) and [boot map](../data/map/MAIN-01-10/boot-reset.tsv). A working MAIN boot ROM alone does not supply that application bridge. Conversely, requiring a healthy PANEL user application would be too strong.

## Stock simulator regression (`cpu`, not `bench`)

After [decoding both stock images outside every checkout](sources.md#decoding-local-main-panel-and-dsp-images), run:

```sh
mise exec -- python -m sim.tests.verify_panel_bridge /path/to/decoded
```

[The regression](../sim/tests/verify_panel_bridge.py) checks both decoded SHA-256s. With stock MAIN and a synthetic serial peer that sends no PANEL ready frame, the boot check at `0x1366` waits about 500 ten-millisecond ticks. MAIN then sets bit 1 at `0xff204c` and runs the polling bridge at `0x26310`. The peer records each host byte and replies with a different byte, testing both directions independently of a local echo. With healthy stock PANEL, MAIN instead receives startup traffic, updates the LCD and answers normal CAT after the timeout window.

This is simulated application execution, **not** a model of programming pins, target boot ROM, electrical timing or flash erasure. It does not establish that a blank or partly programmed PANEL will be silent, handshake or recover. No interrupted-write test was performed.
