# FT-891 stock operating LCD (`0x20`)

![All-on region map of the stock FT-891 operating LCD. The left badges are TNR, VOX, PRC, MON and SPL; the right badges are IPO, ATT, NAR, NB and FST. The center holds VFO, mode, frequency, the S-meter and the sub row. LOCK and four softkey boxes form the bottom strip.](figures/ft-891-lcd-operating.svg)

This is the **normal operating screen layout**, not the factory-reset screen,
not a screenshot, and not the LCD/LED test (`0x74`). The drawing lights all ten
side slots and the dial-lock region so you can locate them. It combines one
choice from each shared region: a VFO and frequency rather than a memory tag,
the RX meter rather than a TX meter, and a sub-VFO rather than Clarifier text.
The frequencies, meter readings, lettering and scale marks are illustrative.
There is no single stock setting that enables every alternative at once.

## Side badges

`L0`–`L4` and `R0`–`R4` are slot names for this guide, not LCD text.
The badge strips occupy `x=0–18` and `x=141–159`. Row `n` starts at `y=8n`.
MAIN decides whether to populate each slot; PANEL renders the supplied text
and style. In normal RX or TX, the badges describe the **settings** below, not
whether audio, RF, or a particular DSP feature is active at that moment. An
overlay may cover a badge even when MAIN still sends it.

| Slot | LCD label | When stock MAIN shows it |
| --- | --- | --- |
| L0 | `TNR` / `ATS` / `LAP` | One slot for menu **16-15 TUNER SELECT**. `TNR` when the external tuner is enabled or waiting; `ATS` for active ATAS, with a blink gate while tuning; `LAP` when LAMP is selected. OFF leaves the slot empty. |
| L1 | `VOX` | VOX is enabled and the selected transmit mode/source supports it. This is not a voice-trigger or TX indicator. |
| L2 | `PRC` | The speech processor is enabled for SSB. This is not the Mic EQ indicator, and does not require the radio to be keyed. |
| L3 | `MON` | The transmit monitor is enabled for the applicable mode. The badge can be shown on receive; it does not mean the radio is playing monitor audio. |
| L4 | `SPL` | Split operation is on. Also shown on receive, before the radio switches to the transmit VFO. |
| R0 | `IPO` | IPO (Intercept Point Optimization) is selected: the RF preamp is bypassed. AMP does not light this slot. |
| R1 | `ATT` | The RF input attenuator is enabled. |
| R2 | `NAR` | Narrow is enabled in the effective receive mode. A change of mode can change the badge without changing the stored setting for the old mode. |
| R3 | `NB` | Noise blanker enabled for the receive VFO, outside FM. This slot is blank in FM even if NB is enabled for another mode. |
| R4 | `FST` | Fast tuning is selected; unrelated to dial lock. |

## Base regions and alternatives

Coordinates are zero-based, with `(0, 0)` at the LCD's upper left, `x` increasing
rightward and `y` downward. Ranges below are inclusive. A framebuffer **page** is
eight rows: `page = floor(y / 8)`. Byte `160 × page + x` holds a vertical column
within that page, bit 0 at its top. The diagram places regions in this 160×48
coordinate space; it does not reproduce the stock glyphs or bitmaps.

| Region | Position or origin | What can appear there |
| --- | --- | --- |
| VFO / memory and mode | VFO box starts at `(21, 0)`; mode text at `(22, 11)` | Active VFO or memory channel badge and operating mode. A memory channel badge replaces the VFO badge; it is not another row. |
| Main frequency or tag | `x=44`, near the top; the optional small 10 Hz digit starts at `x=128` | Main operating frequency or, when selected in memory operation, a 12-character alpha tag in its place. Split and Clarifier can change which frequency MAIN supplies. |
| Main meter | Scale `x=21–138`, pages 2–3, starting at `y=20`; bar `x=41–138`, `y=26–30` | The **S-meter** on RX or **one** of `PO` (power), `ALC`, `SWR`, `COMP` (compression), and `ID` (PA drain current) on TX. The TX meter setting normally chooses the scale; tuner/ATAS states can force SWR. The small detached bar in the drawing represents the stock optional peak marker, not a second reading. The RX/TX change is visible in the meter; the separate front-panel LEDs are not LCD badges. |
| Sub display | Page 4, center between the badges; sub mode at `x=34`, sub frequency/tag at `x=58` | Other VFO icon, mode and frequency, or a 10-character tag instead of the sub frequency when permitted. An alternate 15-character text line starting at `x=21` replaces the **whole** sub display, for example a `CLAR RX`, `CLAR TX` or `CLAR TRX` offset in simplex operation. This row is not a second stock TX meter. |
| Dial lock | `x=0–26`, `y=40–47` | `LOCK` when the main dial is locked. It's a separate region below L4, not a sixth side slot or a softkey. |
| Softkeys | Page 5; four 27-pixel boxes starting at `x=33`, `67`, `101`, `133` | The assigned `[A]`, `[B]`, `[C]` functions and the fourth box above `[CLAR]`, normally `CLA`. `SFT`, `SCP` and `NB` are example assignments. PANEL can invert or blink boxes and draw arrow labels or a stock page arrow where requested. The printed A/B/C/CLAR annotations below the LCD identify physical buttons. |

## Transient overlays

![Six separate operating-screen maps showing approximate affected zones for the QMB banner, DSP or SQL popup, upper and lower two-line toasts, top-center toast, and top-right toast.](figures/ft-891-lcd-overlays.svg)

These are footprints, not additional fields that can all be read at once.
PANEL draws the base frame first. For the main overlay it chooses **QMB**
(Quick Memory Bank) if requested, otherwise **DSP/SQL** if requested,
otherwise the **two-line toast**, in either its upper or lower position.
It can then draw the top-center and top-right messages on top, in that order.
An overlay can hide part of the frequency, meter, sub display, or side column;
for example, the top-right rectangle crosses R0 and R1.

| Overlay | Affected area | Examples |
| --- | --- | --- |
| QMB | Center, across the meter and into page 4 | Temporary `QMB` or `QMB-1` through `QMB-5` banner. |
| DSP / SQL | Meter and sub-display region | The auxiliary adjustment display for SHIFT, WIDTH, NOTCH, DNR, CONTOUR, APF, or SQL. |
| Two-line toast | Central upper **or** central lower area | A setting and its value or state. The upper position covers much of the main frequency area; the lower position covers the meter and sub row. |
| Top center | Over the main readout | Transient status or warning text, such as `HI-SWR` or `WAIT`. |
| Top right | Upper-right corner | A short status such as `REC`, `PLAY`, `TOT` or `APO`. |

Scope, menus, lists, and startup screens have their own [display commands](../panel.md#main--panel-message-formats);
they are not extra layers of the `0x20` layout.

## Where mods reuse the stock layout

These are display-space interactions, not a list of incompatible firmware stacks.

| Mod | Stock area it shares |
| --- | --- |
| [`voltmeter`](https://github.com/fventuri/891flash/tree/main/patch-src/voltmeter) | On `0x20` it writes columns `140–159` of page 0 just before LCD flush, after stock overlays. This can overwrite the R0 `IPO` badge and the right edge of a top-right toast. It is not a dedicated stock voltage field. |
| [`dual-tx-meter`](https://github.com/rwjblue/ft-891-patches/tree/main/patches/dual-tx-meter) | The secondary TX meter replaces the central page-4 sub display while keyed, not the side badges. On RX the stock sub display returns. Stock overlays still draw on top; the main meter stays in pages 2–3. |
| [`softkey-pages`](https://github.com/rwjblue/ft-891-patches/tree/main/patches/softkey-pages) | On normal RX the `P1`/`P2` badge uses the lowest free left slot. It disappears if all five are occupied. The alternate-page preview uses the fourth box (normally `CLA`) for `PG1`/`PG2`; it adds no physical key or LCD slot. |

## Evidence and scope

The geometry and badge checks apply to December 2022 stock **MAIN 01-10**
(decoded SHA-256 [`ce63d753f453…`](../../data/stock-2022-12.toml)) and
**PANEL 01-01** (decoded SHA-256 [`c1235055ea16…`](../../data/stock-2022-12.toml)).
Static evidence (`stock-binary`): MAIN's operating payload builder (`0x0225b0`),
its status label table (`0x0230b8`), and PANEL's operating renderer (`0x002496`),
descriptors (`0x0016e0` onward), and overlay renderer (`0x0034c6`). See the
[wire contract](panel-frame20.md), [meter geometry and timing](tx-meters.md),
and [PANEL payload fields](../panel.md#shared-182-byte-base-operating-payload-0xff295b0xff2a10-offsets-0181).

Stock [RadioSim](../../sim/README.md) spot checks (`cpu`) used blank simulator
FRAM, CAT changes and simulated mic PTT to verify the badge slots, including
IPO/ATT/NAR/NB/FST in USB on both RX and TX and NB suppression in FM.
These checks exercise code paths, not front-panel optics, real RF, or meter
calibration. Mod layout references above are based on their linked sources;
no on-radio check was made for these drawings.
