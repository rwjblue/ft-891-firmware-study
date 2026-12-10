# From the front panel to the firmware

This guide connects the Yaesu FT-891's front-panel controls and numbered menu items to the three processors inside the radio (**MAIN `01-10`**, **PANEL/LCD `01-01`**, and **DSP `02-05`**) for Yaesu's December 2022 firmware package.

**How the three boards divide the work:** **PANEL** (shown as `LCD` in menu `18-03`) scans front-panel keys, rotary encoders, and ADC channel `AN0`, drives LEDs/PWM illumination, and renders MAIN's screen payloads to the 160×48 LCD ([PANEL 01-01 firmware](../panel.md)); **MAIN** holds your radio settings, VFOs, and menus and queues control requests for **DSP**; **DSP** performs audio and RF signal processing. See [Radio architecture & ecosystem](../architecture.md) for processor details.

**Checking your radio's versions:** Hold `F` to enter the numbered menu and check `18-01 MAIN`, `18-02 DSP`, and `18-03 LCD`. This study targets the December 2022 release (`MAIN 01-10`, `DSP 02-05`, `LCD/PANEL 01-01`).

Page numbers below are **printed pages** in the [English Operating Manual](../sources.md) (not PDF viewer page numbers).

| What you do on the radio | Where it lives in firmware | Evidence and limits |
| --- | --- | --- |
| Check firmware versions | Hold `F` → `18-01 MAIN`, `18-02 DSP`, `18-03 LCD` | Upgrade Manual p. 2; all three labels live in stock MAIN. `LCD` on screen and `PANEL` in Yaesu's update notes refer to the same board. Checking a ZIP hash does not tell you what is installed on a radio. |
| Change a display setting (Operating Manual pp. 16–23, 51) | Numbered menu group `02`. PANEL draws the LCD; MAIN stores the setting names. | `stock-binary` MAIN label records and [PANEL 01-01 firmware](../panel.md) (`lcd_update_contrast`, `pwm_update_*`, and `link_rx_dispatch`). Finding a label in MAIN does not mean MAIN draws the pixels. |
| Change mode or tune a VFO (pp. 27–30) | PANEL sends the key/dial input; MAIN updates the selected VFO (variable-frequency oscillator). Menu `07-11 CW FREQ DISPLAY` sets how CW frequencies display. | `manual` plus a [CPU-simulated MAIN-only run](cw-width.md); not a test of every VFO, band-stack recall, or CW-R. |
| Adjust receiver filter WIDTH or Narrow (`WDH` / `NAR`, pp. 33–34, 44–47) | Front-panel function IDs `10 WDH` and `7 NAR` (quick-function menu, not numbered menu items). | `stock-binary` MAIN labels and the [CW WIDTH study](cw-width.md). Menu `12-01 APF WIDTH` is a separate audio-peaking filter control. |
| Select meter or spectrum scope (pp. 35–36, 44–47) | Function IDs `12 MTR` and `13 SCP`; numbered group `13` holds scope settings. | `stock-binary` MAIN labels only; meter calibration and RF scope response are not established by label lookup. |
| Use memories, QMB (Quick Memory Bank), or scan (pp. 31, 37–42) | `QMB` is function ID `21`. Numbered group `05` holds memory-group and scan options. | Label records only; VFO records, band-stack entries, and memory channels are distinct structures. |
| Open the CW (Morse) settings page (pp. 43–50) | Function IDs `30–35` (for example `30 SPD` speed, `33 PTC` pitch, `34 KYR` keyer). Numbered groups `04 KEYER` and `07 MODE CW` are separate. | `stock-binary` MAIN label records; not proof of which gestures are active in every mode. |
| Look up any numbered menu item (pp. 51–55) | Numbered groups `01–18`. Run `mise run study menus "$MAIN"` to list MAIN label locations and printed manual pages. | All 159 menu numbers checked against the Operating Manual by printed page, regardless of print order. |

## Reconstruct the menu and function tables locally

With your own [decoded MAIN `01-10` image](../sources.md#decoding-local-main-panel-and-dsp-images) kept outside this repo:

```sh
MAIN=/path/to/AH065_M_V0110.bin
mise run study menus "$MAIN" --id 07-11
mise run study functions "$MAIN" --id 10
```

Omit `--id` to print the complete table. The hex offsets printed by these commands are **file offsets inside decoded MAIN `01-10`** (which locate the text **labels**, not the code routines that handle those settings, and not MCU RAM addresses). The reader verifies the whole-image SHA-256 before reading any bytes.

- **Numbered menu index (159 settings):** 18 section counts and 18 cumulative row bases. Each record stores a 5-character menu number, 10-character group name, and 20-character title. The reader cross-checks section counts, cumulative bases, and the printed ID inside every record. A menu number like `07-11` is a label ID, not a key number or code address.
- **Front-panel function table (44 entries):** 6-byte records whose first byte gives the label length. IDs `41` and `42` store single LCD glyph codes instead of ASCII text; the reader preserves them as glyph identifiers instead of guessing what they depict. A function ID is independent of the numbered menu.
- Exact table locations and validation logic live in [`ft891study/panel_ui.py`](../../ft891study/panel_ui.py) and are recorded in the [firmware address map](../firmware-map.md).

### Cross-check against your Operating Manual PDF

With Poppler's optional `pdftotext` and your local copy of the [cited English Operating Manual](../sources.md) (keep page breaks enabled):

```sh
pdftotext -layout "/path/to/FT-891 Operating Manual.pdf" "/tmp/ft891-manual.txt"
mise run study menus "$MAIN" --manual-text /tmp/ft891-manual.txt --id 18-03
```

This checks **all 159 menu IDs on printed pages 51–55** even when filtering output with `--id`. It compares per-page ID sets (since some items are printed out of numeric order) and does not assert that titles or default values match word-for-word.

## Next reading

- Curious what happens to CW receive filter width across a mode switch? Read the [CW WIDTH case study](cw-width.md).
- Want to see every mapped address across MAIN and PANEL? Browse the [firmware address map](../firmware-map.md) or [progress & status](../status.md).
