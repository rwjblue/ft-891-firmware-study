# Frequently Asked Questions

Common questions about safety, saved settings, backups, and installing FT-891 Open Firmware.

## Will flashing wipe my menu settings or memory channels?

**No — flashing firmware leaves your menu settings and memory channels intact**, as long as you do not run a `17-01 ALL` factory reset.

Inside the FT-891, your menu settings (including deep menu tweaks such as N4HNH’s configuration guide), memory channels, and factory alignment live on a separate internal settings memory chip (FRAM), not in the firmware flash. Flashing updates the microcontroller firmware only, and every mod that saves its own settings stores them in an unused upper area of that chip so they never overwrite stock settings, memories, or calibration.

A few intentional behavior notes in the Recommended build:

- **BAND SELECT & MODE SELECT pickers:** With **Mode & Sideband Select** installed, both `BAND SELECT` (tap `BAND`) and `MODE SELECT` (hold `BAND`) scroll **4× faster** on the VFO dial (16 counts/cell vs. stock 64) and **no longer auto-select after 0.5 s** — turn VFO or `MULTI`, then click `MULTI` or press `BAND` to confirm (press `F` or PTT to cancel). Choosing `SSB` opens `LSB / AUTO / USB` and saves the sideband per band and VFO while keeping Menu `11-07 SSB BFO` on `AUTO` so other bands stay standard.
- **DATA filter default:** `DATA-U` and `DATA-L` default to `3000 Hz` instead of stock `500 Hz` so digital waterfalls aren’t clipped (and can be tuned anywhere from `500 Hz` to `3000 Hz` in Menu `19-07 DATA WIDTH`); manual `WDH` adjustments and `NAR` (`300 Hz`) still work normally.
- **Per-band filter memory:** IF width, shift, DNR, Contour, Notch, APF, and Clarifier stay remembered per band and VFO instead of resetting on band changes (configurable `ALL` / `SFT+WDH` / `OFF` in Menu `19-06 BAND FILTERS`).
- **Menu Group 19 (`MODS`):** Installed Open Firmware mods expose their own native numbered settings (`19-01`–`19-09` plus Quick Tune’s `19-11` and `19-12`; CAT `EX1901`–`EX1909`, `EX1911` and `EX1912`) right after `18-03 LCD VERSION`, with rollback-safe cursor persistence if you restore stock firmware.
- **S-Meter Hold (`19-09 TX SMETER HOLD`):** Displays a **TX-only** reminder badge in the right badge column showing your last 5 s RX peak S-meter reading while transmitting (clears on unkey; configurable `OFF / 3s–10s` in Menu `19-09`). It is separate from stock Menu `02-05 PEAK HOLD`, which still controls the peak-hold tick on the live RX/TX meter bar.
- **Clarifier XIT toggle:** Holding `[CLAR]` (~1 s) on RX turns Clarifier on in temporary TX (XIT) mode or flips `RX ↔ TX` in RAM without modifying your saved Menu `05-18 CLAR SELECT`.
- **Smart Quick Dial & VFO Dial Steps:** Extended step choices in Menu `14-01` (`AUTO` default / `1–500 kHz`) and `14-02`/`14-03`/`14-05` (`50Hz`, `100Hz`, `10Hz/1kHz`) stay inside the stock menu block and roll back cleanly to valid stock settings if you reinstall Yaesu firmware.

## Does it work on a MARS-modded FT-891?

**There are no known conflicts with MARS-modded radios.** The Recommended build never touches the radio’s jumper/region configuration or TX band-limit logic, and the optional US 60 m VFO mod stays completely inactive on MARS-modded or non-US radios.

Flashing works the same way as a normal Yaesu firmware update — it updates the microcontroller firmware without touching internal settings memory (where the saved jumper/region configuration lives) or the physical hardware jumpers. Whether a radio has the hardware jumper mod or a software mod, flashing does not undo it.

One honest caveat: we haven’t personally bench-tested on a MARS-modded FT-891 yet. As with any firmware update, capture a read-only settings backup on the [Install & Backup page](https://ft891.n1rwj.com/flash.html#backup) before flashing — and avoid a `17-01 ALL` factory reset if your mod is software-only, since a full reset re-reads the physical hardware jumpers.

## What is FRAM, and can the site’s backup tool restore it?

**FRAM** (Ferroelectric RAM) is simply the 32 KiB internal non-volatile memory chip inside the FT-891 that holds your menu settings, memory channels, and unique per-radio factory alignment. Neither reinstalling firmware nor running `17-01 ALL` can recreate that factory alignment.

Before your first flash, Step 2 of the [Install & Backup page](https://ft891.n1rwj.com/flash.html#backup) captures a verified 2-pass backup of all 32 KiB over the Enhanced USB CAT port.

- **Read-only by design:** The site’s backup tool only *reads* internal memory (it never writes raw memory back to the radio). Keep both matching backup files somewhere safe and private — they are for safekeeping and service recovery, not one-click restore.
- **Backing up and restoring menus & memories:** If you want an easy way to back up and restore your menu settings and memory channels day-to-day, standard CAT programming and backup software (such as RT Systems) works the same way on Open Firmware as on stock.

For full safety details, see the [Recovery guide](recovery.md#before-changing-firmware).

## Can I go back to stock Yaesu firmware?

**Yes.** Switch to **Restore Stock** on the [Install & Backup page](https://ft891.n1rwj.com/flash.html) and flash your original December 2022 Yaesu firmware files back over USB. Restoring stock firmware also leaves your saved menu settings and memories intact.

**Important for late-production radios (factory DSP newer than V02-05, e.g. V02-08):** Newer FT-891 units use a revised DSP board (`EDSP-UNIT` rev 5 with a TI `TLV320AIC3204` audio codec instead of the earlier `CS4270`) and ship from the factory with DSP firmware newer than Yaesu’s December 2022 package (such as factory **DSP `V02-08`** vs. bundled `DSP V02-05`). Never downgrade DSP to `V02-05` (with **Restore Stock** or Yaesu’s updater) — doing so locks up the front panel and RX/TX until Yaesu Technical Support restores the factory DSP version. Standard MAIN + PANEL mods never touch DSP (and MAIN-only builds run normally alongside untouched factory `DSP V02-08`), and the Web Flasher disables unneeded boards and hard-blocks detected board downgrades automatically.

MAIN’s built-in Renesas bootloader runs independently of the main firmware, so MAIN can still accept stock firmware even if an update fails to start. PANEL and DSP have different update paths and caveats — read [Can I reinstall stock FT-891 firmware?](recovery.md) before flashing.

## Are my Yaesu firmware files or radio backups uploaded anywhere?

**No.** This site does not host Yaesu firmware, manuals, or graphics, and nothing you drop into the browser is uploaded to any server.

Your December 2022 Yaesu update ZIP, patched images, and internal memory backups stay strictly inside your local browser (cached in local browser storage so you don’t have to re-select them between the Simulator and Installer).

## Which boards do I need to flash, and how do I check what’s installed?

The FT-891 has three separate processors — **MAIN**, **PANEL**, and **DSP** — explained in [How the radio works](how-the-radio-works.md).

- **Which boards change:** Depends on the features you choose. Standard mods (including the Recommended build) touch **MAIN** only (or **MAIN + PANEL** for display features like Live Supply Voltage and Dual TX Meters) and **never touch DSP**. Only optional DSP mods — the experimental ±24 kHz Panadapter, DSP Idle Sleep (`dsp-idle`), [Controlled-Envelope SSB (`cessb`)](https://ft891.n1rwj.com/features.html?mod=cessb), [Spectral DNR / NR2 (`spectral-dnr`)](https://ft891.n1rwj.com/features.html?mod=spectral-dnr), and [USB CAT voice memory transfer](https://ft891.n1rwj.com/features.html?mod=cat-dvs-upload) — update **DSP**, and all five strictly require confirmed `18-02 DSP VERSION` `V02-05` (`CS4270` codec — never downgrade a factory `V02-06+` radio such as `V02-08`). The [Install page](https://ft891.n1rwj.com/flash.html) tells you exactly which boards your selection needs and walks you through them one at a time, starting MAIN in **Dry Run** by default.
- **Checking what’s installed:** Every build embeds a 10-character build code shown in **Menu 18-01 MAIN** and returned by CAT `VS;` (which encodes your full mod configuration across all flashed boards). **Menu 18-02 DSP** and **Menu 18-03 LCD (PANEL)** intentionally continue to show their stock base versions (such as `V02-05` / `V01-01`) even after those boards are flashed with Open Firmware. Paste your Menu `18-01` code into [My Firmware](https://ft891.n1rwj.com/decoder.html) to see every installed feature, open its tailored Operator’s Manual, and check what has changed since you flashed.

## Will CAT software, digital modes, or my tuner keep working?

**Yes.** Stock CAT commands, logging software, WSJT-X / fldigi / flrig, and external tuners behave the same as stock firmware:

- **Digital modes:** `DATA-U` and `DATA-L` open at `3000 Hz` by default instead of `500 Hz`, so your full waterfall is visible right away.
- **New CAT helpers:** Mods only add new, non-conflicting CAT queries (such as `RM8;` for supply voltage, `VS;` for build version, and `EX19XX;` for Group 19 `MODS` menu settings) without changing stock CAT responses.
- **Tuners & ATAS-120A:** External tuners (like the FC-50) work normally, and the optional **ATAS-120A Tuning** mod fixes 40 m overshoot while keeping stock overcurrent protection and the 10 W tuning limit intact.

## Can I try everything before touching my radio?

**Yes.** Open the [Live Simulator](https://ft891.n1rwj.com/simulator.html) and load your official December 2022 Yaesu firmware ZIP. It runs the real MAIN and PANEL firmware locally in your browser via WebAssembly — including a side-by-side **Compare vs. Stock** mode — so you can test every shortcut, menu, and display change with zero hardware risk.

## What do the test status badges mean?

**Yes — you can flash `Simulator tested` mods to your radio.** Test status badges describe how much physical hardware testing a mod’s current minor version has received, not whether the mod can be installed.

| Badge | What it means | Can I flash it? |
| --- | --- | --- |
| **Radio tested** | Verified on a physical FT-891 for this minor version. | Yes — ready to flash. |
| **Simulator tested** | Verified in our H8SX CPU and dual-MCU firmware simulator, but not yet re-checked on a physical FT-891 for this minor version. | Yes — can be flashed to your radio. Back up FRAM first and test carefully. |
| **Untested** | Bundled, but not yet verified on a physical radio or in automated simulator tests for this version. | Yes, but treat as experimental. |
| **Known issue** | A hardware or functional problem has been reported for this version. | Read the attached warning before flashing. |

**Why does a mod sometimes drop back to `Simulator tested`?** Verification status is tracked by `major.minor` version (`1.0.0` → `1.0.1` keeps its status, while a feature update like `1.0` → `1.1` or `2.0` resets automatically until that new version is re-verified on a physical radio).

A few other labels you may see alongside test status mean separate things:

- **Optional:** Not checked in the Recommended build by default, but still selectable and flashable in **Customize** or **Install**.
- **Transmits RF / Bench use only:** The feature can key the transmitter (such as Quick Tune or SWR Sweep). Quick Tune defaults to a 5 W ceiling and AUTO; check Menu 19-11 and 19-12 before starting. SWR Sweep is for a rated shielded load only, never on air.
- **Not in browser simulator:** Some PC-host features (such as the experimental ±24 kHz DSP Panadapter) can be flashed to a compatible `DSP 02-05` radio but are not simulated in the browser.
- **Lab mode (`?lab=1`):** An opt-in browser flag for unfinished or experimental site tools.
