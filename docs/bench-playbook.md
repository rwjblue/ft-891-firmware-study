# Hardware bench verification playbook

This playbook gives a staged, lowest-risk-first sequence for breaking `bench = 0` on a physical Yaesu FT-891 — starting with **zero-flash stock observations**, checking **backups and programming entry** with the [pinned 891flash build](../data/891flash-web.toml), stepping through [`rwjblue/ft-891-patches`](https://github.com/rwjblue/ft-891-patches) prototypes in order of blast radius, and recording verified `bench` evidence back into this repository.

> **The study CLI never contacts a radio.** The [hosted flasher](https://ft891.n1rwj.com/flash.html) uses a [pinned 891flash engine](../data/891flash-web.toml) and can access hardware. A backup or dry run is not a write verification. See [recovery limits](recovery.md) before proceeding. Never transmit without a suitable load or matched antenna.

---

**[December 12 radio tests](bench-2026-12-12.md):** After the MAIN-only trial, a paired MAIN + PANEL install showed both meters, programmable shortcuts, MODE SELECT and CW WIDTH recall. These are partial observations, not completed cards, recovery tests or stock map evidence.

## Bench setup checklist

- [ ] FT-891 connected to a stable 13.8 V supply (ideally with an external DMM or power meter to compare against `VDD` ADC calibration).
- [ ] **50 Ω dummy load** connected to the antenna jack before any TX check.
- [ ] USB cable connected to the host computer; confirm both virtual COM ports (Enhanced CAT + Standard) are visible.
- [ ] Official `FT-891_Firmware_Update_2022_12.zip` verified locally outside any Git checkout:
  ```sh
  mise run study inventory /path/to/FT-891_Firmware_Update_2022_12.zip
  ```
- [ ] Unmodified stock `AH065_M_V0110.SFL` and `AH065_P_V0101.SFL` extracted into a scratch folder outside every checkout, available for a possible reinstall. Read [MAIN/PANEL recovery limits](recovery.md) first.
- [ ] Photograph or export current radio settings / menu favorites (`04-01`, `11-07`, `16-01`–`16-06`, `[A]`/`[B]`/`[C]` assignments, CAT baud/RTS) before flashing.

---

## Stage 0 — Zero-flash stock baseline (receive-only)

No modification is needed. Only record `bench` for what you directly observe. For the CW comparison alone, skip the programming setup and start with steps 1 and 2.

1. **[Confirm stock firmware versions](hardware.md)** in `18-01 MAIN VERSION` (`01-10`), `18-02 DSP VERSION` (`02-05` on earlier `CS4270` boards, or newer factory `02-06+` such as `02-08` on late-production `EDSP-UNIT` rev 5 boards — leave `02-06+` DSP untouched; see [Do not downgrade newer factory DSP firmware](recovery.md#do-not-downgrade-newer-factory-dsp-firmware)), and `18-03 LCD VERSION` (`01-01` for PANEL).
2. **Run the 2-minute CW WIDTH bench card** ([`docs/studies/cw-width.md`](studies/cw-width.md#receive-only-bench-card--still-open)):
   - Disconnect CAT clients, select CW, set a non-default narrow `WDH` (e.g., 300 Hz) and note `NAR`.
   - Switch `CW → SSB → CW` on the same band/VFO without changing bands.
   - Record both the displayed `WDH`/`NAR` values **and** whether the audible receive passband actually widened or stayed narrow.
   - Separately test a band recall (`CW` → another band → back to original band).
3. **Record stock hardware calibration points** (for cross-checking [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim)):
   - Time from pressing `[PWR]` until the YAESU splash clears and front-panel keys respond (simulator currently expects ~5.5–6.0 s).
   - Stock `[F]` long-hold Menu entry duration (expected ~1.0 s).
   - CAT sanity check over USB (`ID;` → `ID0650;`, `FA;`, `MD0;`, `PC;`, `RM1;`).

4. **Mandatory before any flash:** capture the entire 32 KiB FRAM twice using the [binary USB CAT `SPR` read protocol](cat.md#full-fram-backup-over-enhanced-usb-cat). Never send the paired `SPW` restore command during capture. `E0;` and `E8;` omit the unit-specific 302-byte alignment table at `0x000a..0x0137`; a `17-01 ALL` reset cannot reconstruct it.

   In the [Web Flasher](https://ft891.n1rwj.com/flash.html#backup), keep the radio in normal mode. Close other CAT clients, match the baud rate and select **Inspect & Capture Verified Backup** on the Enhanced port. Save **Download Pass 1** and **Download Pass 2**, not two copies of one file. Browser storage is not an offline backup. Treat the full bundle as private too.

   Store both independent captures privately outside every Git/jj checkout. Verify offline with Node (no Python or npm setup required for this command):

   ```sh
   mise run study fram-verify /private/path/pass1.bin /private/path/pass2.bin
   ```

   **Stop** unless size, SHA-256 and byte comparison, both signatures (`a5 5a` at offsets 2 and 4) and the nonblank alignment check all pass. A single-file check is diagnostic only. Investigate any nonblank patch arena bytes (`0x556a..0x7fff`) before allocating there; even zero or erased bytes do not prove the space is free. Preserve both files and the digest offline with the unit identity. Never publish these files or use another unit's backup.

---

## Stage 1 — Check programming entry and stock installation

**Experimental only:** [MAIN #190](main-sum.md) reproduced Yaesu’s PC checksum calculation, not the boot ROM’s coverage. Stop at inquiries unless an update is independently needed. For a browser update, use **Connect & Verify** on the intended radio in normal mode first. Changing the port or CAT rate or disconnecting USB invalidates that check. Save the local MCU diagnostics separately from the earlier backup ZIP.

**No verified Stage 0 pair, no flash.** Follow the current Yaesu Firmware Update Manual for your hardware. The following is a preflight cross-check, not a substitute. Close CAT clients. Change only one board at a time and do not interrupt a write.

- Power down, switch the external supply **off**, unplug DC and disconnect other cables except the verified USB connection. For a dry run, connect USB if needed. Set the rear PGM switch with power removed. Reconnect DC to the still-off supply; follow the board-specific entry below.
- **MAIN:** PGM **left**. Switch on the supply; leave `[PWR/LOCK]` alone. A blank display is expected.
- **PANEL:** Use [fresh entry for each hosted attempt](panel-relay.md#interim-hosted-policy), including after a dry run. The CLI map diagnostic is separate. PGM **right** (also the normal and DSP position; do not select a DSP update). With supply on, hold `[BAND]` and `[FAST]` while pressing `[PWR/LOCK]`. Expect a blank screen and orange TX/BUSY LED; use 19200 baud, 8N2. Stop on unexpected indications.
- For either MCU record the raw sum, expected value and reported `0x4B` total separately. Both require the [Yaesu PC calculation](main-sum.md). MAIN also requires the erase map and full byte comparison; hosted PANEL uses neither. Do not accept the raw sum as an alternative. The PANEL reply and readback through MAIN are not yet bench-confirmed. Check vector 0: MAIN `0x000007c8`, PANEL `0x000010f6`. Do not rely on automatic checks alone ([891flash #5](https://github.com/fventuri/891flash/issues/5)). Missing or mismatched verification means stop. If erase or programming may still be active, maintain power and USB, do not retry, and follow the [stop and service criteria](recovery.md#if-programming-fails).
- After completion, switch the supply off and remove DC before returning PGM to **right**. Restore normal cabling and check all versions. Yaesu's upgrade procedure calls for `17-01 ALL`; this clears user settings and cannot repair alignment. A same-version patch test that retains settings to assess persistence is a separate experiment, not Yaesu's upgrade procedure. Never assume a stock reflash also restores FRAM.

**Comparing MAIN handshakes ([#209](https://github.com/rwjblue/ft-891-firmware-study/issues/209)):** A dry run ends after the inquiries. Closing the browser port doesn’t establish that MAIN is ready for another initial handshake. With a healthy radio and no unresolved operation, compare read-only attempts in the same powered session and after fresh MAIN entry. Keep the same tab, USB port and image. Save each diagnostics file before the next attempt; record the power sequence, last phase and outcome. Stop on unexpected behavior. Never use a live attempt as a connection test. A fake port can exercise the UI, not establish a hardware requirement or predict PANEL or DSP behavior.

Before testing a prototype, record a read-only handshake separately for each intended board. It checks communication, not recovery. Do not erase a healthy board just to test rollback. If a MAIN-only stock install is needed, use the correct unmodified image, verify the result, then check cold boot, versions, display, keys, receive and CAT. Even a successful install on a healthy radio cannot prove recovery after power loss. PANEL also depends on a working MAIN bridge; see [why the boards differ](recovery.md#why-main-and-panel-differ).

### What survives a Web Flasher reload

**Connect & Verify** is recommended before programming setup. It checks the FT-891 model on the selected port at the chosen CAT rate. It doesn’t start a backup, identify an individual radio or distinguish MAIN from PANEL. Keep this page and USB connection. A reload, disconnect, port change or baud change clears the check. In Step 2, **Change Port** checks the new port automatically. Cancelling the picker keeps the previous verification. FRAM capture still requires a current check.

If you’re already in programming mode after a reload, don’t send normal-mode CAT commands. **Stop if a write may be active or the connection is uncertain.** Otherwise, for an independently needed write, check the physical radio and board, select the Enhanced port and check the prepared image. With Dry Run off, **Proceed without CAT verification** skips only the model check for that attempt. Erase confirmation is separate. Changing port, baud, board or image clears both choices. Neither is saved or shared. MCU diagnostics mark an explicit skip with `normalModeCatSkipped: true` rather than reporting a verified connection.

Why the page can’t recover the previous check:

- macOS can show distinct TTY paths. For USB, [Web Serial](https://serial.spec.whatwg.org/#serialportinfo-dictionary) and [Chromium’s web interface](https://github.com/chromium/chromium/blob/f3ec08f697b3ac1529425444291c33802a190fe5/third_party/blink/renderer/modules/serial/serial_port_info.idl) expose vendor and product IDs, not the path, interface number or adapter serial number. Enhanced and Standard can look identical, as can two radios. The adapter isn’t the board.
- [Chromium’s permission store](https://github.com/chromium/chromium/blob/f3ec08f697b3ac1529425444291c33802a190fe5/chrome/browser/serial/serial_chooser_context.cc#L548-L628) can match eligible USB ports by device instance ID on Windows or by vendor, product and serial number elsewhere, plus the driver name on macOS. Those are browser-internal checks. [`getPorts()`](https://serial.spec.whatwg.org/#getports-method) lists permitted, available ports. Neither their order nor a single result proves which one answered earlier.
- [Blink caches port objects](https://github.com/chromium/chromium/blob/f3ec08f697b3ac1529425444291c33802a190fe5/third_party/blink/renderer/modules/serial/serial.cc#L432-L472) by internal token within a navigator context. The page compares the actual object, not its metadata. Reloading creates a new context. A saved backup, matching build or past CAT reply cannot bind a new handle to that check. The page doesn’t enumerate or open ports on load.

To test this without hardware, use the [disposable Chromium setup](panel-relay.md#independent-map-diagnostic) with no cached firmware. Run `agent-browser --session "$SESSION" eval --stdin < tests/cat_choice_browser.js` on the loopback flasher. It verifies a fake port, reloads, selects another with identical USB IDs and checks that an invalid synthetic image still stops the attempt. This doesn’t test USB routing, disconnect timing or board behavior. Skipping CAT doesn’t resume a bootloader session or relax any protocol check.

---

## Stage 2 — Incremental bench order for `ft-891-patches`

**Do not use the kit's full 2D preset for the 2D trial below.** It includes
Quick Tune and ATAS. Test those separately in 2E and 2F. The [kit builder](https://github.com/rwjblue/ft-891-patches/blob/main/tools/bench_kit.py)
builds each candidate from stock. Look in 2B for the separate Quick Tune
and ATAS builds and in 2C for the dual meter alone. Check the patch list
and image hashes before each trial.

Follow the [kit setup](https://github.com/rwjblue/ft-891-patches#local-checks-and-toolchain) or [private build instructions](patch-specs.md#running-build-patch-public-vs-private-json). Keep originals and candidates outside all checkouts. Never use an earlier stage's output as the base for the next.

### Step 2A — `band-filters` then `data-wide-default` (MAIN only)
- **Why first:** Single 2-byte `rts` at `0x00324a` (0 B cave, 0 B RAM, 0 B FRAM; do **not** stack with upstream `ifshift_preserve`).
- Walk through [`patches/band-filters/bench-card.md`](https://github.com/rwjblue/ft-891-patches/blob/main/patches/band-filters/bench-card.md): verify per-band `WDH`/`SFT`/`DNR`/`APF`/`CONTOUR`/`NOTCH`/`CLAR` survive `[BAND]` hops, `[A/B]` swaps, and CAT `BS` commands across SSB, CW, and DATA.

- In a separate build, check `data-wide-default`: enter DATA-U and DATA-L with WIDTH disabled and verify the 3000 Hz default, then check explicit narrow widths and return to SSB. Confirm the receive passband, not just the label.

### Step 2B — `key-bus` + front-panel plugins (MAIN only)
- Stack `key-bus` + `display-bus` + `menu-favorites` + `idle-multi` + `softkey-pages` (or upstream `modekeys`) + `lifecycle-bus` + `function-pages` + `profiles` (plus qualified Step 2A mods). Add one at a time, checking the corresponding [open patch issues](https://github.com/rwjblue/ft-891-patches/issues) first. Do not proceed with a build affected by a TX, memory or persistence defect.
- Focus specifically on **physical ergonomics and real-time timing** that simulation cannot fully judge:
  - **`key-bus`:** Does quick-tap `< 250 ms` feel snappy for `F-LIST`? Is the `250 ms – 2.0 s` Shift preview window comfortable, and does releasing without tapping a second key cancel cleanly without flickering? Does holding `2.0 s` enter Menu reliably?
  - **[`mode-select`](https://github.com/rwjblue/ft-891-patches/blob/main/patches/mode-select/bench-card.md):** On RX, hold BAND, choose SSB and try both knobs. Check click and timeout, untouched dismissal, CW pitch return and global Menu 11-07 after restart. Restore the original setting.
  - **`menu-favorites`:** On RX, release F and check the value before turning. Try KEYER TYPE (04-01) and global SSB BFO (11-07) from Shift and both plain pages. Check 16-01 through 16-06 show the named setting and watts. Try 16-05 on HF SSB and verify only 50 MHz AM changes. Check each click, dismissal, focus and restart. Restore settings and bindings. Other numbered items open highlighted. [The 1.7 bench card](https://github.com/rwjblue/ft-891-patches/blob/9f0788111abeadba1584112f818408e8675f2347/patches/menu-favorites/bench-card.md) keeps FK v1 serial timing and persistence separate from front-panel checks. Both are simulator-only for 1.7.
  - **`idle-multi`:** Plain idle MULTI (`WDH`) and `[F]` + MULTI (`16-01 HF SSB PWR`) feel, live bar rendering, no conflict with Quick Dial / VFO-B / Clarifier / Menu ([bench card](https://github.com/rwjblue/ft-891-patches/blob/9f0788111abeadba1584112f818408e8675f2347/patches/idle-multi/bench-card.md)).
  - **`softkey-pages`:** Switch pages with `[F]+[CLAR]`. Look for `P1`/`P2` in a free left RX slot and inverted `PG2`/`PG1` over CLAR for the destination. Check plain `[CLAR]`, identical assignments and restart on P2. On P1 in Menu browse, tap A on 16-03, check `P1 A? A=OK`, then tap A again. Check HFP, P2 WDH and shared Shift KEY separately. Restore the original key via F-LIST ([bench card](https://github.com/rwjblue/ft-891-patches/blob/9f0788111abeadba1584112f818408e8675f2347/patches/softkey-pages/bench-card.md)).
  - **`profiles` 0.3:** `F → MODS → PROFL` opening press and empty-slot safety, `MULTI` scroll `P1:SSB`–`P4:USR`, long-hold `MULTI` (~1 s) save beep + `SAVED`, short-tap `MULTI` load across SSB/CW/FT8, and verify CAT rate/RTS (`05-06`–`05-08`) and calibration (`05-17`) remain untouched ([bench card](https://github.com/rwjblue/ft-891-patches/blob/9f0788111abeadba1584112f818408e8675f2347/patches/profiles/bench-card.md)).

**FK v1 qualification remains open.** Keep these checks separate from TX
trials. Follow the [idle RX rules](configuration-protocol.md#start-a-session)
and record discovery through `END` for each layout. Compare one confirmed
receive-only change with a fresh read, panel labels and a cold restart.
Verify that the inactive page or mode can be edited without switching,
that dial assignments don't change values and that restoring the original
bindings works. Stop on ambiguity. Never retry an uncertain write. The
[0.1 dial report](bench-2026-12-12.md) isn't a test of 0.3 or a resolved issue.

With Profiles and pages, check `BIND MODS: A B C`, cancellation and a grid
shortcut. PROFL itself should be denied. Recheck all six labels after a
build change. Never press an assigned tool to identify it: QTUNE can start
immediately and SWEEP can request an automatic pass. Keep SWEEP out of
MAIN-only checks; it requires a matched PANEL and remains bench-only.

### Step 2C — `dual-tx-meter` (MAIN + PANEL, 50 Ω dummy load)

**Bench kit steps 2C and 2D remain offline.** The separate [experimental hosted PANEL path](panel-relay.md#interim-hosted-policy) does not qualify paired kit installs or the hardware checks below.

- Test `dual-tx-meter` alone first. Only check coexistence with upstream `voltmeter` in a separate qualified build.
- Start at **10 W** into a 50 Ω dummy load; check RX baseline on Page 4 (no artifacts), then key PTT across `MTR` modes (`PO`→`PO+SWR`, `SWR`→`SWR+PO`, `ALC`→`ALC+PO`, `COMP`→`COMP+ALC`, `ID`→`ID+PO`):
  - With `voltmeter` installed, confirm simultaneous Page 0 voltage + Page 4 dual meter bar with zero flicker or pixel bleed.
  - Confirm VFO-B / Clarifier / memory tag restores cleanly on unkey ([bench card](https://github.com/rwjblue/ft-891-patches/blob/main/patches/dual-tx-meter/bench-card.md)).

### Step 2D — Qualified receive and display stack

Combine only individually verified Step 2A–2C mods with individually qualified community mods (`voltmeter`, `bandupdown` and `quickdial_fine`). Check the exact Quick Dial build for [the reset bug](https://github.com/fventuri/891flash/issues/8) first. A simulator preset is not a flash list. Exclude [WAIT defer](https://github.com/fventuri/891flash/issues/6) (hides tuner WAIT) and [scope](https://github.com/fventuri/891flash/issues/7) (MAIN RAM collisions) pending verified fixes.

- Verify CAT logging software (`ID;`, `FA;`, `MD0;`, `PC;`, `RM8;`), CW keying, PTT TX/RX transitions, and cold power-cycle persistence together.

---

### Step 2E — Quick Tune (TX verification)

`quick-tune` `1.0.0` was verified on a physical FT-891 on 2026-12-13 (external wattmeter confirmed output stayed at or below 5 W through key-up and return to RX). That result does not qualify 2.6. Check Menu 19-11 (5–10 W ceiling) and 19-12 (AUTO up to 30 s or fixed 2–30 s) first. Verify the default 5 W limit, lower operating limits, AUTO early stop and timeout separately. STABLE does not prove RX or a match. Highlighting QTUNE or assigning it does not start it. Pressing MULTI on QTUNE or pressing a bound letter on idle RX requests a carrier immediately, without confirmation. For independent verification, always test into a rated 50 Ω dummy load and external wattmeter, checking single-press start, cancellation, and restoration of mode and power. Stop on overshoot, stuck TX, or unexpected power changes.

### Step 2F — ATAS (separate live-antenna test)

Only after hardening and simulator abort tests, use `atas-tune` (with `menu-bus`) with a real grounded ATAS-120A, suitable direct DC path and current-limited supply. Remove the dummy load and any instruments that block or short coax bias. Observe licensing and RF exposure limits. Check Menu `19-01 ATAS TARGET` (`CAT EX1901`) target selection before tuning; monitor the 10 W tune cycle and motor current. Verify operator abort stops both carrier and motor drive before attempting convergence. Stop on sustained high SWR, excessive current, unexpected motion or failure to unkey. Do not combine the TX tests until each passes independently.

---

## Stage 3 — Promoting `bench` evidence back into the repos

After a bench session, record observations separately from [stock map promotions](https://github.com/rwjblue/ft-891-firmware-study/issues/220):

1. **Promote `data/map/` rows to `bench`:** For symbols directly observed on physical hardware (e.g., CW WIDTH behavior, key timings, `VDD` ADC channel, `0x20` wire/LCD slots, FRAM persistence), change their evidence column from `stock-binary` or `cpu` to `bench` in `data/map/<BOARD>-<VERSION>/*.tsv` and record the concise bench observation in the row note and relevant `docs/studies/*.md` page.
2. **Reconcile simulator deltas:** If real-radio splash time, `[F]` hold thresholds, ADC scaling, or LCD contrast/redraw behavior differs from `rwjblue/ft891-sim` (`ft891-sim-core`), file or land a calibration fix with a unit test.
3. **Update `docs/status.md` and `site/web/catalog.js`:**
   - Read `mise run study progress`, update the live evidence table in `docs/status.md` and run `mise run check`. The report does not edit Markdown.
   - Record partial checks and problems separately from a complete card. Pin the raw patch JSON SHA-256 in [the catalog](../site/web/catalog.js); [test records](../site/web/patch_evidence.js) match both ID and digest. A new artifact starts untested. Do not copy observations or upstream results to it. Without a matching receipt, report only the observed behavior and recipe, never a file-level pass.
   - Only after the exact patch passes its full card, update its README, record the full result separately from upstream reports and consider an upstream PR to [`fventuri/891flash`](https://github.com/fventuri/891flash).
