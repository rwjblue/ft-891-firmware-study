# From the front panel to the firmware

Page numbers below are printed pages in the [English Operating Manual](sources.md), not PDF viewer page numbers. The map is for the December 2022 FT-891 package only.

| What the operator does | Where to look | Evidence and limits |
| --- | --- | --- |
| Read a firmware version | Hold F for the numbered menu; 18-01 MAIN, 18-02 DSP, 18-03 LCD | Upgrade Manual p. 2; all three labels are in stock MAIN. “LCD” on screen and “PANEL” in the update notes refer to the same board. An archive fingerprint doesn't identify what's installed on a radio. |
| Adjust a display setting (OM pp. 16–23, 51) | Numbered group 02. PANEL draws the LCD; MAIN contains the setting names. | Stock MAIN label records and [PANEL 01-01 firmware](panel.md) (`lcd_update_contrast`, `pwm_update_*`, and `link_rx_dispatch`). Finding a label in MAIN does not mean MAIN draws the pixels. |
| Change mode or tune a VFO (pp. 27–30) | The panel supplies the input; MAIN updates the selected VFO. 07-11 CW FREQ DISPLAY affects how a CW frequency is represented. | Manual and a [seeded MAIN-only observation](cw-width.md); not a test of every VFO, band-stack recall, or CW-R. |
| Open the receiver's WIDTH or NAR control (pp. 33–34, 44–47) | Function IDs 10 WDH and 7 NAR. These are not numbered menu items. | Stock MAIN labels and [CW width selector](cw-width.md). 12-01 APF WIDTH is a different filter control. |
| Select the meter or scope (pp. 35–36, 44–47) | Function IDs 12 MTR and 13 SCP; group 13 holds scope settings. | Stock MAIN labels; meter calibration and the scope's RF response aren't established by the label lookup. |
| Use memories, QMB or scan (pp. 31, 37–42) | QMB is function ID 21. Group 05 includes memory-group and scan options. | Names only here; a VFO record, a band-stack entry and a memory channel are not interchangeable. |
| Use the CW settings page (pp. 43–50) | Function IDs 30–35; e.g. 30 SPD, 33 PTC (pitch) and 34 KYR. Numbered groups 04 KEYER and 07 MODE CW are separate. | Stock MAIN label records; not proof of which gestures are available in each mode. |
| Look up a numbered setting (pp. 51–55) | Groups 01–18. Use `study menus` to get the MAIN label offset and printed manual page. | All 159 menu numbers checked against the Operating Manual by page, without depending on print order. |

## Reconstruct the two indices

The following are **file offsets in decoded MAIN 01-10**, not MCU RAM addresses. The tool checks the whole-image digest first.

- The numbered menu has 18 section counts and 18 cumulative row indices. Each label record contains a five-character menu number, a ten-character group and a twenty-character title. The reader checks the counts against the bases **and** the printed ID inside each record. Thus “07-11” is a menu number, not a physical key number or a code address.
- The function-name table has 44 six-byte records. The first character gives the label length. IDs 41 and 42 contain single LCD glyphs rather than ASCII letters; the reader preserves them as glyph identifiers instead of guessing what they depict. A function ID is not an index into the numbered menu.
- Exact table locations and validations: [panel_ui.py](../ft891study/panel_ui.py). To cross-check the numbered menu against your copy of the PDF, see [Contributing](../CONTRIBUTING.md).

**Three views of one radio:** PANEL scans front-panel keys, encoders, and ADC channel `AN0`, drives LEDs/PWM illumination, and renders MAIN's screen payloads to the 160×48 LCD ([PANEL 01-01 firmware](panel.md)); MAIN holds the operator state and queues settings for DSP; DSP performs signal processing. MAIN's and DSP's roles are still based on [upstream analysis](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/MAIN_FIRMWARE_ANALYSIS.md), not yet a full board inspection in this project. The next useful observation for the CW case is whether the displayed number and the received passband change together.
