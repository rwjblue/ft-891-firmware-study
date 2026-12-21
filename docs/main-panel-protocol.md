# MAIN ↔ PANEL serial protocol and custom control head evaluation

**The FT-891 control head does not use I2C.** MAIN `01-10` and PANEL `01-01` communicate over a full-duplex **asynchronous UART** (`MAIN SCI5` ↔ `PANEL SCI4`) at **115,200 baud, 8N2**, carrying structured radio/display state from MAIN to the head and compact key, encoder, and AF-pot reports from the head back to MAIN.

Because MAIN sends **semantic UI payloads** (BCD frequencies, mode codes, meter values, 151-bin spectrum scope traces, menu strings, softkey labels, and LED bits) rather than raw LCD pixels, replacing the stock control head with a modern microcontroller such as an ESP32 — with a larger display and additional knobs or buttons — is architecturally straightforward. This document specifies the complete wire protocol across both MCUs and evaluates the engineering requirements, extension options, and remaining hardware bench checks for building an alternative control head.

## Scope and evidence

All protocol rules, frame lengths, RAM/register addresses, and timing constants below apply to December 2022 stock **MAIN `01-10`** (`AH065_M_V0110.SFL`, decoded SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`) and **PANEL `01-01`** (`AH065_P_V0101.SFL`, decoded SHA-256 `c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef`; see [stock inventory](../data/stock-2022-12.toml) and [evidence levels](sources.md#evidence-levels)):

- **`stock-binary`:** Verified statically from both decoded firmware images and the private decompilation export (`data/map/MAIN-01-10/panel-link.tsv`, `panel-screens.tsv`, `controls.tsv`; `data/map/PANEL-01-01/link.tsv`, `input.tsv`, `display.tsv`).
- **`cpu`:** Cross-board `0x20` framing, change suppression, ring-buffer dispatch, key/MULTI dispatch, and dual-MCU boot/operating runs are executed in [RadioSim](../sim/README.md) and the differential suites ([`0x20` contract](studies/panel-frame20.md), [key dispatcher](studies/key-dispatch.md), [MULTI knob router](studies/multi-knob.md), [TX/RX meters](studies/tx-meters.md)).
- **`bench` (open):** Physical separation-cable pinout, electrical voltage levels, supply current budget, and live logic-analyzer wire capture have **not** been measured in this study. See [Hardware and bench verification checklist](#hardware-and-bench-verification-checklist) before connecting external hardware to a radio.

## Physical layer, framing, and timing

### UART configuration (`stock-binary` / `manual`)

Both H8SX/1653R processors configure their link UARTs identically during normal operation (`panel_sci5_init` at MAIN `0x026002`; `link_sci4_init` at PANEL `0x008960`):

| Parameter | Normal operating link | PANEL firmware-update bridge (`0x026310`) |
| --- | --- | --- |
| Peripherals | MAIN `SCI5` ↔ PANEL `SCI4` | MAIN `SCI4` (USB) ↔ MAIN `SCI5` ↔ PANEL `SCI4` (mask-ROM loader) |
| Format | Asynchronous **8N2** (`SMR = 0x08`, `SCMR = 0xf2`, LSB first, non-inverted) | Asynchronous **8N2** (`SMR = 0x08`, polled `SCR = 0x30`) |
| Bit-rate register | `BRR = 5`, `CKS = 0` (`n = 0`) | `BRR = 0x23` (35), `CKS = 0` |
| Nominal baud rate | **115,200 bps** (`22.1184 MHz / (32 × 6)`) | **19,200 bps** (`22.1184 MHz / (32 × 36)`) |
| Wire time per byte | 11 bit-times ≈ **95.5 µs** | 11 bit-times ≈ **573 µs** |
| Largest frame on wire | 386 B (`0x40` menu) ≈ **36.9 ms** | 134 B write block (see [panel-relay.md](panel-relay.md)) |

Nominal baud rate assumes the same 22.1184 MHz peripheral clock that matches CAT `BRR` values (`0x8e`/`0x47`/`0x23`/`0x11` → 4800/9600/19200/38400 bps; see [MAIN CAT commands](cat.md)) and the 1 ms TPU tick (`TGRA = 0x56b7`). Confirm the physical bit period on a logic analyzer before locking UART dividers on hardware (`bench`).

### Packet format and control bytes (`stock-binary`)

Every multi-byte packet in both directions uses fixed-length framing determined solely by the leading command byte (there is no length byte on the wire):

```text
+---------------+-------------------------------+------------------+
|  cmd (1 B)    |  payload (fixed N bytes)      |  checksum (1 B)  |
+---------------+-------------------------------+------------------+
```

- **Checksum:** `checksum = (cmd + sum(payload[0..N-1])) & 0xff` (8-bit modular sum, verified in MAIN `panel_tx_checksum_sum` `0x0222ee` / `vector_rxi5` `0x02605a` and PANEL `link_tx_frame` `0x00968e` / `vector_rxi4` `0x0089da`).
- **Single-byte control codes** (no payload, no checksum, parsed only when the receiver is in idle state `0`):
  - `0x06` (`ACK`): Confirms a received framed packet passed checksum verification.
  - `0x15` (`NAK`): Reports a checksum mismatch (sent by PANEL; **not** sent by MAIN — see below).
  - `0x5a 0x5a` (MAIN → PANEL only, unframed, before any normal framed packet locks `indicator_flags` bit 7): Enters `DSP WRITE MODE` screen (`dsp_firmware_passthrough_bridge` `0x0204ea` sends `0x5a` three times TX-only; PANEL triggers on two `0x5a` bytes).
  - `0x55` (MAIN → PANEL only, unframed, while in `DSP WRITE MODE`): Starts blinking `DSP WRITE MODE` after a permanent SCI error halt in `0x0204ea`.

### Timing, ACK/NAK, retry, and parser asymmetries (`stock-binary`)

Several strict timing and error-handling details matter directly to an alternative control head:

| Rule | MAIN `01-10` behavior | Implication for a custom head |
| --- | --- | --- |
| **ACK turnaround (`panel_tx_ack_timeout`)** | `vector_txi5` (`0x02629c`) arms `panel_tx_ack_timeout = 5` base ticks (**~5 ms**) as soon as the last byte is loaded into `TDR`. `panel_link_timeout_tick` (`0x0220d4`) flags retry on expiry. | **Send `0x06` within < 5 ms** of receiving a valid MAIN frame's checksum byte. Handle framing and ACK in a UART ISR or high-priority task — never block behind display rendering or Wi-Fi. |
| **MAIN RX inter-byte timeout (`panel_rx_timeout`)** | `vector_rxi5` (`0x02605a`) reloads `panel_rx_timeout = 5` base ticks (**~5 ms**) on every received byte; expiry resets `panel_rx_state` to idle (`0`) and drops partial frames. | Transmit each `0xf0`, `0xe0`, or `0xe1` frame contiguously with **< 5 ms** inter-byte gaps. |
| **MAIN never sends `NAK`** | On a bad checksum in `vector_rxi5`, MAIN resets to idle silently without sending `0x15`. | Rely on an ACK timeout (stock PANEL uses 5 ms for `0xe0` and 10 ms for `0xf0`) to retry `0xf0` and `0xe0` if no `0x06` returns. |
| **Unknown byte resync (state `3`)** | Both receivers enter discard state `3` on an unrecognized opcode in idle state `0` and stay there until the RX timeout expires (5 ms on MAIN; 10 ms on PANEL). | Wait > 6 ms quiet time before retrying if frame sync is ever lost. |
| **MAIN TX cadence & retries** | `panel_link_tx_task` (`0x021f64`) prioritizes pending `0x06` ACKs, checks LED changes (`0x31`) every **10 ms**, and builds screen frames every **50 ms** (~20 Hz max). Unchanged screen payloads are suppressed via `memcmp_and_copy`. Failed frames retry on subsequent 50 ms cycles up to **3 total attempts** (`panel_tx_retry_remaining = 3`). | Expect screen updates up to ~20 fps when values change and silence when idle. Unchanged frames are not re-sent. |
| **Head TX retry contract** | `0xf0`: ACK'd by MAIN (`panel_link_flags |= 0x20`). `0xe0`: ACK'd by MAIN. `0xe1`: **fire-and-forget** (MAIN never ACKs `0xe1`). | Retry `0xf0` until `0x06` arrives; retry `0xe0` up to 3 attempts on timeout; never wait for ACK on `0xe1`. |
| **`0x70` startup ACK gate** | MAIN keeps `panel_tx_trigger_flags` bits 7..6 armed until `0x06` arrives for the `0x70` startup frame. | Always ACK `0x70` (as with all 11 MAIN commands), or MAIN will keep retrying `0x70` instead of transitioning to `0x20`/`0x21`. |

### Boot handshake, 5-second timeout, and boot chords (`stock-binary` / `cpu`)

At power-on, MAIN executes `panel_power_and_reset_init` (`0x000992`) → `boot_panel_key_mode_check` (`0x001366`):

1. **Power & UART init:** MAIN asserts `PON` (`io_phdr |= 0x40`) and initializes `SCI5` at 115,200 8N2 (`panel_sci5_init`, `0x026002`).
2. **5-second `0xf0` window:** `boot_panel_key_mode_check` loops for **500 slow ticks (~5.0 s)** waiting for `panel_link_flags` bit 7 (set when `panel_rx_dispatch` `0x0261be` receives a valid `0xf0` frame).
   - **If no valid `0xf0` arrives within ~5 s:** MAIN sets `boot_update_bridge_flags |= 0x02` and enters `panel_firmware_passthrough_bridge` (`0x026310`) at **19,200 baud 8N2**, staying in update-bridge mode until power cycle (verified in `sim/tests/verify_panel_bridge.py`; see [recovery.md](recovery.md#stock-simulator-regression-cpu-not-bench)).
   - **Boot-time discard latch hazard (`cpu` verified):** Inside `boot_panel_key_mode_check`, MAIN does **not** call `panel_link_timeout_tick()`. If a custom head transmits mid-frame or stray bytes while MAIN is initializing `SCI5` (e.g., an externally powered head streaming `0xf0` during MAIN's FRAM init), `vector_rxi5` enters discard state `3` and can never recover before the 5-second timeout drops MAIN into the update bridge. Keep the head TX line idle high until MAIN asserts `PON` (and wait ~200–450 ms, matching stock PANEL's startup delay) before sending the first `0xf0`.
   - **BCD version validation:** `panel_rx_validate_bcd_ver` (`0x026228`) rejects `0xf0` silently unless both version bytes (`payload[0]` and `payload[1]`) are valid packed BCD (each nibble `0..9`). Stock PANEL sends `0x01, 0x01` (`01-01`). A custom head may send `0x01, 0x01` for strict compatibility or any valid packed BCD (e.g., `0x90, 0x01`), which MAIN displays in Menu `18-03 LCD VERSION` and CAT `VERAH065H;`.
3. **Initial state unpack & encoder baseline sync:** On valid `0xf0`, MAIN queues `0x06` ACK, arms the `0x70` power-on screen (`panel_tx_trigger_flags |= 0x80`), unpacks the initial keys/ADC/encoders from `0xf0`, and zeroes initial encoder deltas via `panel_encoders_sync_baseline` (`0x00b4e4`).
4. **Boot key-chord check:** MAIN immediately runs `key_debounce` (`0x00d014`, requiring two consecutive identical 10 ms samples of the 4-byte matrix) and checks six two-byte power-on key chords in `boot_panel_key_mode_check` (`0x001366`), including `[F]+[C]` (DSP Write Mode → `0x0204ea`), Factory Reset, Service Alignment, LCD/LED Test (`0x74`), and Version Info (`0x71`).
   - For normal boot, send `0xff, 0xff` in `0xf0` payload bytes `6` and `7` (all 13 active-low panel keys released).
   - A custom head can intentionally assert a chord (such as `[F]+[C]` = `0xdd, 0xff`) in `0xf0` if the operator selects a service/update boot option from the head's own UI.

## Head → MAIN message specification

Only three packet types exist from the control head to MAIN (`panel_rx_dispatch` `0x0261be`; PANEL `display_service_entry` `0x0095e8` and `link_tx_service` `0x00936a`):

| Cmd | Payload | Wire len | ACK? | Purpose |
| --- | ---: | ---: | --- | --- |
| `0xf0` | 14 B | 16 B | Yes (`0x06`) | Boot ready, BCD version, and initial control snapshot (sent once at boot; retried until ACK). |
| `0xe0` | 6 B | 8 B | Yes (`0x06`) | Debounced front-panel keys, AF-gain ADC (`AN0`), RF/SQL encoder (`enc3`), and discrete input bit. |
| `0xe1` | 2 B | 4 B | **No** | High-rate rotary encoder counters for MAIN dial (`enc1`) and MULTI knob (`enc2`). |

### `0xf0` — Startup ready and initial snapshot (14 B payload, 16 B wire)

| Payload offset | Wire offset | Value / encoding | MAIN consumer (`0x0261be`) |
| ---: | ---: | --- | --- |
| `0` | `1` | Major version, packed BCD (stock `0x01`, nibbles `0..9` required) | `panel_version_major` (`0xff2006`) |
| `1` | `2` | Minor version, packed BCD (stock `0x01`, nibbles `0..9` required) | `panel_version_minor` (`0xff2007`) |
| `2..5` | `3..6` | `0x00, 0x00, 0x00, 0x00` (reserved / unread by MAIN) | — |
| `6` | `7` | Initial key port 0, **active-low** (`0xff` = none pressed) | Inverted (`^ 0xff`) → `panel_keys_port0_raw` (`0xff2476`) |
| `7` | `8` | Initial key port 1, **active-low**, upper 3 bits `1` (`0xff` = none pressed) | Inverted (`^ 0xff`) → `band_fast_key_bits` (`0xff2477`) |
| `8` | `9` | Initial AF-gain ADC (`AN0`, `0x00..0xff`) | `panel_adc_an0_raw` (`0xff2474`) |
| `9` | `10` | Initial RF/SQL encoder (`enc3`) low byte | `panel_enc3_raw` (`0xff2425`) + synced baseline |
| `10` | `11` | Bit 0 = discrete input (`PANEL 0xfffba2` bit 4); bits 7..1 = `0` | `panel_input_bit4_raw` (`0xff2475`) |
| `11` | `12` | `0x00` (unused padding) | — |
| `12` | `13` | Initial MAIN dial (`enc1`) low byte (stock sends `0x00`) | `panel_enc1_raw` (`0xff241f`) + synced baseline |
| `13` | `14` | Initial MULTI knob (`enc2`) low byte (stock sends `0x00`) | `panel_enc2_raw` (`0xff2422`) + synced baseline |

Example normal-boot `0xf0` frame (stock version `01-01`, all keys released, AF gain mid-scale `0x80`, encoders `0x00`):

```text
f0  01 01 00 00 00 00 ff ff 80 00 00 00 00 00  70
```

Checksum check: `(0xf0 + 0x01 + 0x01 + 0xff + 0xff + 0x80) & 0xff = 0x370 & 0xff = 0x70`.

### `0xe0` — Keys, AF gain, RF/SQL encoder, and discrete input (6 B payload, 8 B wire)

Sent whenever any of bytes `0..5` changes (`link_tx_service` `0x00936a`):

| Payload offset | Wire offset | Field | MAIN consumer |
| ---: | ---: | --- | --- |
| `0` | `1` | Key port 0 (**active-low**: `0` = pressed, `1` = released) | `^ 0xff` → `panel_keys_port0_raw` (`0xff2476`) |
| `1` | `2` | Key port 1 (**active-low** in bits 4..0; bits 7..5 = `1`, i.e., `\| 0xe0`) | `^ 0xff` → `band_fast_key_bits` (`0xff2477`) |
| `2` | `3` | AF gain (`0x00..0xff`) | `panel_adc_an0_raw` (`0xff2474`) → `af_gain_dac_update` (`0x02c560`) |
| `3` | `4` | RF/SQL encoder (`enc3`) wrapping 8-bit counter | `panel_enc3_raw` (`0xff2425`) → `rf_sql_encoder_update` (`0x0298a0`) |
| `4` | `5` | Bit 0 = discrete input (`PANEL 0xfffba2` bit 4); bits 7..1 = `0` | `panel_input_bit4_raw` (`0xff2475`) → `panel_power_gpio_pm4_sync` (`0x02aa96`) |
| `5` | `6` | `0x00` (unused padding on stock MAIN) | Ignored by stock MAIN |

#### Front-panel key bit map (`0xe0` bytes `0..1`, `cpu` verified in `RadioSim`)

All 13 UART-carried buttons are active-low on the wire (`1` = released, `0` = pressed; MAIN inverts both bytes before `key_debounce` `0x00d014` and the 3-state press / short-release / 1-second long-hold / repeat / multi-key dispatcher in [key-dispatch.md](studies/key-dispatch.md)):

| `0xe0` byte | Bit | Mask (pressed = cleared) | Key ID (`ft891_board.h`) | Front-panel button |
| ---: | ---: | --- | ---: | --- |
| `0` | `0` | `& ~0x01` | `0` | `MULTI` knob push |
| `0` | `1` | `& ~0x02` | `1` | `[F]` |
| `0` | `2` | `& ~0x04` | `2` | `[A]` |
| `0` | `3` | `& ~0x08` | `3` | `[B]` |
| `0` | `4` | `& ~0x10` | `4` | `[CLAR]` |
| `0` | `5` | `& ~0x20` | `5` | `[C]` |
| `0` | `6` | `& ~0x40` | `6` | `[QMB]` |
| `0` | `7` | `& ~0x80` | `7` | `[M→A]` |
| `1` | `0` | `& ~0x01` | `8` | `[A→M]` |
| `1` | `1` | `& ~0x02` | `9` | `[V/M]` |
| `1` | `2` | `& ~0x04` | `10` | `[A/B]` |
| `1` | `3` | `& ~0x08` | `11` | `[BAND]` (`BAND`/`MODE` in manual; `KEY(BD)` in schematic) |
| `1` | `4` | `& ~0x10` | `12` | `[FAST]` (`KEY(BU)` in schematic) |
| `1` | `5..7` | Keep `1` (`\| 0xe0`) | — | Unused (must stay `1` so `^ 0xff` yields `0` in MAIN) |

**Not on the UART:** `[PWR/LOCK]` (Key ID `13`) is wired directly to MAIN `Port 1 bit 3` (active-low; `IRQ3` standby wake / `power_button_task` `0x000fc2`). A short press (< 100 slow ticks ≈ 1.0 s) calls `panel_lock_toggle_action` to toggle dial `LOCK`, while holding for 100 slow ticks drops `PON` (`io_phdr` bit 6), flushes FRAM, and enters standby `sleep`. Because this signal bypasses `SCI5`, a custom head must keep it wired on the dedicated power-switch line.

#### AF gain (`0xe0` byte `2`), RF/SQL (`0xe0` byte `3`), and discrete bit (`0xe0` byte `4`)

- **AF gain (`AN0`, byte `2`):** `af_gain_dac_update` (`0x02c560`) compares `panel_adc_an0_raw` against `active_af_gain_value` using a **`> 3` deadband**. When `|new - active| > 3`, MAIN clears the CAT AF-gain override flag (`cat_af_gain_override_flags &= ~0x80`), adopts the new byte, and resets APO. Before writing MAIN's audio DAC (`io_dadr0`), values `< 8` are clamped to `0` (hard mute). A custom head using a digital encoder or touch slider instead of a pot should step by at least `4` (or send `0x00` to mute) so MAIN always registers the change.
- **RF/SQL encoder (`enc3`, byte `3`):** `rf_sql_encoder_update` (`0x0298a0`) computes the signed 8-bit modular delta `delta = (int8_t)(enc3_new - enc3_prev)`:
  - `delta > 0` (CW): increments RF gain by `+1` (clamped `0..30`) or squelch by `+5` (clamped `0..100`, arming the `SQL` DSP popup).
  - `delta < 0` (CCW): decrements RF gain by `-1` or squelch by `-5`.
  - In normal operating mode, MAIN steps **1 unit per `0xe0` report** regardless of `|delta|`; only Service Alignment Mode consumes the magnitude. Send one `0xe0` update per detent (wrapping modulo 256).
- **Discrete input (`byte 4`, bit `0`):** `panel_power_gpio_pm4_sync` (`0x02aa96`) mirrors the **inverted** value of `panel_input_bit4_raw & 1` onto MAIN `io_pmdr` bit 4. Its physical schematic net on PANEL (`0xfffba2` bit 4) and MAIN (`PM4`) has not yet been traced (`bench` / schematic check required); default to `0x00` until verified on hardware.

### `0xe1` — Fast rotary encoders (2 B payload, 4 B wire, no ACK)

Sent whenever `enc1` or `enc2` changes (`link_tx_service` `0x00936a`, paced every 10 ms on stock PANEL):

| Payload offset | Wire offset | Field | MAIN consumer & **polarity** |
| ---: | ---: | --- | --- |
| `0` | `1` | `enc1` — MAIN VFO dial (8-bit wrapping counter) | `main_dial_handler` (`0x00b532`): `delta = (int8_t)(new - prev)`. **Positive (`+1..+127`) = CW / frequency UP** (`band_step_flags` bit 2 = `0`); **negative (`-1..-127`) = CCW / frequency DOWN** (bit 2 = `1`). Magnitude `\|delta\|` scales tuning steps directly. |
| `1` | `2` | `enc2` — `MULTI` knob (8-bit wrapping counter) | `multi_knob_handler` (`0x00b902`): `delta = (int8_t)(new - prev)`. **INVERTED polarity vs `enc1`: negative (`-1..-127`) = CW / increment / scroll-down** (`band_step_flags` bit 2 = `0`); **positive (`+1..+127`) = CCW / decrement / scroll-up** (bit 2 = `1`). |

**Implementer cautions for `0xe1`:**

- Keep each per-packet delta strictly within `[-127, +127]` (`-128` / `0x80` negates to `0x80` in 8-bit two's complement).
- Stock PANEL's TPU2 phase counter produces 4 quadrature counts per `MULTI` detent (`-4` CW, `+4` CCW; see `sim/core/ft891_board.c`), while menu/list/parameter handlers (`menu_scroll_item` `0x00fdcc`, `knob_step_u8_wrap` `0x00bf8c`) step by **1 item per changed `0xe1` packet** and Quick Dial uses `|delta|`. Sending `-4`/`+4` per detent (or `-1`/`+1` for fine Quick Dial) matches stock behavior closely; tune to taste if using a different encoder PPR.
- Because `0xe1` is unacknowledged, a custom head should emit the updated running counter byte (never a raw delta) so a dropped packet self-heals on the next tick — MAIN automatically catches up via modular subtraction.

## MAIN → Head message specification

MAIN emits 11 framed command types (`panel_tx_build_frame` `0x02200c`, `panel_tx_led_poll` `0x022150`; PANEL dispatch table `rx_cmd_ids` `0x008b7a` / `rx_cmd_lengths` `0x008b86`), plus two unframed byte codes during DSP firmware updates:

| Cmd | Payload | Wire len | Uses 182 B base? | Purpose |
| --- | ---: | ---: | --- | --- |
| `0x20` | 182 B | 184 B | Yes (`0..181`) | Normal operating screen (VFO/mem, mode, frequencies, S/TX meter, 10 badges, LOCK, 4 softkeys, overlays). |
| `0x21` | 366 B | 368 B | Yes (`0..181`) | Spectrum scope screen (base + 184 B scope block: span, RX/TX/center freqs, 151 trace bins, 3 softkeys). |
| `0x31` | 1 B | 3 B | No | Status LED update (polled every 10 ms; handled directly inside PANEL's `vector_rxi4` ISR). |
| `0x40` | 384 B | 386 B | Yes (`0..181`) | Numbered menu list (`01-01`–`18-03`: 4 visible rows of menu number, group, title, and live value). |
| `0x42` | 378 B | 380 B | Yes (`0..181`) | Dual-mode list & text editor (3-row memory/QMB list or 2-line CW/alpha-tag editor with cursor). |
| `0x43` | 291 B | 293 B | Yes (`0..181`) | Popup icon/button grids (`F-LIST` pages `0..5`, Band, Mode, Meter, AGC, and Factory Reset). |
| `0x70` | 379 B | 381 B | Yes (`0..181`) | Power-on splash message (base + 13 B startup banner/callsign/BCD supply voltage + 184 B scope block). |
| `0x71` | 100 B | 102 B | No | Four-line text screen (Version Info: 17-char header + three 20-char lines). |
| `0x72` | 240 B | 242 B | Yes (`0..181`) | Service Alignment Mode `ADJ` two-row quick-adjustment screen. |
| `0x74` | 1 B | 3 B | No | Hardware LCD/LED test (`0x00` = all black + LEDs off; `0x01` = all white + LEDs on). |
| `0x76` | 1 B | 3 B | No | Firmware `WRITE MODE` screen + LED bits (`5..7`). |
| `0x5a 0x5a` | — | 2 B (raw) | No | Unframed `DSP WRITE MODE` entry (valid before first framed command). |
| `0x55` | — | 1 B (raw) | No | Unframed `DSP WRITE MODE` error blink (after `0x5a 0x5a`). |

### Shared 182-byte base operating payload (`0x20`, `0x21`, `0x40`, `0x42`, `0x43`, `0x70`, `0x72`)

Offsets below are **payload offsets** (`0..181`, i.e., wire bytes `1..182` immediately after the opcode). Full rendering semantics and overlapping regions on the stock 160×48 LCD are detailed in [panel.md](panel.md#shared-182-byte-base-operating-payload-0xff295b0xff2a10-offsets-0181) and [panel-operating-lcd.md](studies/panel-operating-lcd.md).

| Offset | Size | Field | Encoding |
| --- | ---: | --- | --- |
| `0` | 1 | `op_vfo_mem_kind` | `0` = blank, `1` = VFO indicator, `>= 2` = memory channel indicator. |
| `1` | 1 | `op_vfoa_mode` | VFO-A mode index `0..10`: `0=LSB`, `1=USB`, `2=CWU`, `3=CWL`, `4=AM`, `5=FM`, `6=R-L`, `7=R-U`, `8=D-L`, `9=D-U`, `10=blank`. |
| `2` | 1 | `op_vfob_mode` | VFO-B mode index `0..10` (same table). |
| `3` | 1 | `op_vfo_flags` | Bit 7: `1` = VFO-B is main (swap main/sub mode lookup). Bit 6: allow alpha tag in sub area. Bits 1..0: memory channel digit width (`0`→1 char, `1`→2 chars, `2`→3 chars). |
| `4` | 1 | `op_contrast_and_pwm3` | Bits 7..4: LCD contrast (`1..15`). Bits 3..0: backlight/illumination PWM ch3 (`1..15`). |
| `5` | 1 | `op_pwm_tmr0_tmr1` | Bits 7..4: TMR0 PWM (`1..15`). Bits 3..0: TMR1 PWM (`1..15`). *(Custom heads can map these nibbles to TFT backlight and key-LED brightness.)* |
| `6` | 1 | `op_display_attr` | Bit 7 + bits 2..0: softkey bar page marker. Bit 6: invert memory box. Bit 5: alternate sub-VFO icon. |
| `7` | 1 | `op_overlay_flags` | Overlay presence bits (stock draw priority: bit 6 QMB > bit 5 DSP/SQL popup > bit 0 two-line center toast [bit 3 = lower row]; then bit 1 top-center toast; then bit 2 top-right toast [bit 4 = 5 vs 6 chars]). |
| `8` | 1 | `op_dsp_popup_kind` | `0=SHIFT`, `1=WIDTH`, `2=NOTCH`, `3=DNR`, `4=CONT` (notch/A), `5=CONT` (peak/B), `6=APF`, `7=SQL`. |
| `9..10` | 2 | `op_dsp_popup_val` | Big-endian popup value: `0` (`SHIFT`) = signed 16-bit Hz; `1` (`WIDTH`) = unsigned 16-bit Hz; `2`/`4`/`5` (`NOTCH`/`CONT`) = unsigned 16-bit in **10 Hz units** (×10 for Hz); `3` (`DNR`) = `val_lo` `1..15`; `6` (`APF`) = signed 8-bit `val_lo` (in 10 Hz steps); `7` (`SQL`) = `val_lo` `0..100`. |
| `11` | 1 | `op_qmb_index` | `0..5` → `QMB` through `QMB-5`. |
| `12` | 1 | `op_meter_mode` | Bits 7..6: peak-hold (`0`=off, `1`=0.5 s, `2`=1.0 s, `3`=2.0 s). Bit 4: `0`=RX S-meter, `1`=TX meter. Bits 2..0: TX scale (`0=PO`, `1=ALC`, `2=SWR`, `3=COMP`, `4=ID`). |
| `13` | 1 | `op_meter_value` | Raw meter level `0..255` (stock scales to `0..98` bar pixels; MAIN applies ±2 hysteresis). |
| `14` | 1 | `op_screen_mode_flags` | Bit 7: return to scope screen after `0x70` startup hold expires. Bit 0: mirrored to `PANEL io_p1dr` bit 3. |
| `15` | 1 | *(unused)* | Zero in stock; unread by stock PANEL. |
| `16..18` | 3 | `op_mem_channel_text` | 3-character ASCII memory channel label. |
| `19` | 1 | `op_main_freq_flags` | Bit 7: MHz decimal dot. Bit 6: kHz decimal dot. Bit 5: suppress up to 4 leading zeros. Bit 4: show 10 Hz digit. Bit 0: display 12-char alpha tag (`24..35`) instead of frequency. |
| `20..23` | 4 | `op_main_freq_bcd` | 8 packed BCD digits, MSN first, `10 MHz` down to `1 Hz` (`[10M\|1M, 100k\|10k, 1k\|100, 10\|1]`; `cpu` verified in H8SX simulation: `14,074,000 Hz` = `14 07 40 00`, `7,074,000 Hz` = `07 07 40 00`; nibble `> 9` = blank). |
| `24..35` | 12 | `op_alpha_tag_text` | 12-char ASCII alpha tag (12 chars in main area, or first 10 chars in sub area). |
| `36` | 1 | `op_sub_freq_flags` | Bits 7..4: same formatting flags as `op_main_freq_flags`. Bit 1: show alpha tag in sub row (when `op_vfo_flags` bit 6 = 1). Bit 0: show 15-char `op_sub_text_line` (`41..55`, e.g., `CLAR` offset) instead of sub VFO. |
| `37..40` | 4 | `op_sub_freq_bcd` | 8 packed BCD digits for sub VFO. |
| `41..55` | 15 | `op_sub_text_line` | 15-char ASCII sub-row text (e.g., Clarifier offset). |
| `56..75` | 20 | Left badges `L0..L4` | 5 × 4-byte records `[flags, c0, c1, c2]`: bit 7 = visible, bit 6 = inverted/filled box, bit 5 = 2-char centered. Stock slots: `TNR/ATS/LAP`, `VOX`, `PRC`, `MON`, `SPL`. |
| `76` | 1 | `op_lock_icon_flag` | Bit 7 = `1` → main dial `LOCK` is active. |
| `77..79` | 3 | *(unused)* | Zero in stock; unread by stock PANEL. |
| `80..99` | 20 | Right badges `R0..R4` | 5 × 4-byte records, same format as `L0..L4`. Stock slots: `IPO`, `ATT`, `NAR`, `NB`, `FST`. |
| `100..117` | 18 | Softkeys `[A]`, `[B]`, `[C]` | 3 × 6-byte records `[attr, c0..c4]`: bit 7 = inverted/active, bit 6 = blink, bits 2..0 = label length (`0..3` chars; 1-char `0x86` / `0x87` = left / right arrow glyphs). |
| `118..123` | 6 | 4th softkey (`[CLAR]` / `PG`) | Same 6-byte format as `[A]`–`[C]`. |
| `124..137` | 14 | `op_toast_center_line1` | 14-char top line of two-line center toast. |
| `138..151` | 14 | `op_toast_center_line2` | 14-char bottom line of two-line center toast. |
| `152..161` | 10 | `op_toast_top_center` | 10-char top-center alert banner (e.g., `HI-SWR`, `WAIT`). |
| `162..167` | 6 | `op_toast_top_right` | 5- or 6-char top-right banner (e.g., `REC`, `PLAY`, `TOT`, `APO`). |
| `168..169` | 2 | *(patch slot: `dual-tx-meter`)* | Unused zero padding in stock MAIN; carries secondary TX meter type & value when `dual-tx-meter` is installed ([panel-frame20.md](studies/panel-frame20.md)). |
| `170..179` | 10 | *(unused)* | Unused zero padding in stock MAIN. |
| `180..181` | 2 | *(patch slot: `voltmeter`)* | Unused zero padding in stock MAIN; carries 2-byte packed-BCD live supply voltage `VDD` when `voltmeter` is installed. |

### Screen-specific and status payloads

#### `0x21` — Spectrum scope extension (+184 B at payload offsets `182..365`)

Also appended at offsets `195..378` inside `0x70`:

| Rel. offset | Size | Field | Encoding |
| --- | ---: | --- | --- |
| `+0` | 1 | `scope_level_offset` | `0`, `1`, or `2` (vertical baseline shift: 0 / 8 / 16 px on stock LCD). |
| `+1..2` | 2 | `scope_span_code` | Big-endian span code: `0x0177` = 5 kHz, `0x02ee` = 10 kHz, `0x05dc` = 20 kHz, `0x0ea6` = 50 kHz, other = 100 kHz. |
| `+3..6` | 4 | `scope_rx_freq` | 32-bit big-endian RX frequency. |
| `+7..10` | 4 | `scope_tx_freq` | 32-bit big-endian TX frequency. |
| `+11..14` | 4 | `scope_center_freq` | 32-bit big-endian scope center frequency. |
| `+15..165` | 151 | `scope_trace_bins` | 151 unsigned bin amplitudes across the span (stock scales to 0..25 px). |
| `+166..183` | 18 | Scope softkeys | 3 × 6-byte softkey records (same format as `0x20` offsets `100..117`). |

#### `0x31` — Status LEDs (1 B payload, 3 B wire)

Sent whenever the wire LED byte changes (polled every 10 ms by `panel_tx_led_poll` `0x022150`). Note that `panel_update_led_status` (`0x022fb0`) translates MAIN RAM's `radio_led_status_flags` (`0xff2037`: bit 7 = TX, bit 6 = BUSY) into a **different** bit order on the wire (`cpu` verified in RadioSim):

| Payload bit | Mask | Meaning on wire (`cpu` verified) | Stock PANEL output (`0xfffba6`) |
| ---: | --- | --- | --- |
| `7` | `0x80` | **Aux / tone** indicator (CW ZIN zero-beat / FM CTCSS-DCS match / LED test pattern) | Bit `5` |
| `6` | `0x40` | **TX** indicator (active during transmit; confirmed `0x40` on live PTT) | Bit `6` |
| `5` | `0x20` | **RX / BUSY** indicator (squelch open, RX busy, or PLL unlock) | Bit `7` |
| `4..0` | `0x1f` | Unused (`0`) | Ignored |

*(Note: Physical RGB LED dye wiring of `0xfffba6` bits 5–7 should still be confirmed against the PANEL schematic or a bench check; `0x40` = TX and `0x20` = RX/BUSY match `panel_tx_led_poll` and RadioSim's panel LED outputs.)*

#### `0x40` — Numbered menu list (+202 B at payload offsets `182..383`)

- `+0`: `menu_list_flags` — bits 1..0 = selected row (`0..3`); bit 3 = invert/highlight selected row (edit vs browse).
- `+1`: padding (`0`).
- `+2..201`: four 50-byte row records, each structured as: `+0..4` = 5-char menu number (e.g., `07-11`), `+5..14` = 10-char group name, `+15..29` = 15-char item title, `+30..34` = 5-byte gap, `+35..44` = 10-char formatted live value (15 bytes staged by MAIN; stock PANEL draws 10), `+45..49` = 5-byte tail.

#### `0x42` — Three-row list / alpha-tag text editor (+196 B at payload offsets `182..377`)

- `+0`: `edit_cursor_pos` — bits 5..0 = cursor index `0..49` across two 25-char lines.
- `+1`: `edit_screen_flags` — bits 1..0 = selected row (`0..2`), bit 3 = `1` for text-edit mode / `0` for 3-row memory/QMB list, bit 4 = blink cursor.
- `+2..27`: 26-char header string.
- `+28..177`: three 50-byte text rows (or 25-char prompt + 25-char editable buffer in text-edit mode).
- `+178..195`: 3 × 6-byte bottom softkeys.

#### `0x43` — Popup icon / button grid (+109 B at payload offsets `182..290`)

- `+0`: `fgrid_selected_index` (cursor index).
- `+1`: `fgrid_layout_id` (`0..10`):
  - `0..5`: `F-LIST` function grid pages 1–6 (`panel_build_function_grid_screen`, `0x024690`).
  - `6`: Band Select (`panel_build_band_select_screen`, `0x024f54`; bit 5 `0x20` in slot `attr` inserts a decimal dot between two digits, e.g., `18` → `1.8`).
  - `7`: Mode Select (`panel_build_mode_select_screen`, `0x0250d8`: `SSB`, `CW`, `RTTY`, `DATA`, `AM`, `FM`).
  - `8`: Meter Select (`panel_build_meter_agc_select_screen`, `0x02447e`: `PO`, `ALC`, `SWR`, `COMP`, `IDD`).
  - `9`: AGC Select (`0x02447e`: `AUTO`, `FAST`, `MID`, `SLOW`, `OFF`).
  - `10`: Factory Reset confirmation (`panel_build_factory_reset_screen`, `0x025206`: `ALL`, `DATA`, `FUNC`; stock omits bottom softkeys).
- `+2`: padding.
- `+3..18`: 16-char header string.
- `+19..108`: up to fifteen 6-byte grid button slots `[attr, c0..c4]` (bit 7 = inverted/active, bit 5 = decimal-dot flag on Band Select, bits 2..0 = label length `0..5`).

#### `0x70`, `0x71`, `0x72`, `0x74`, `0x76` — Startup, version, alignment, test, and write screens

- **`0x70` (379 B):** `0..181` = 182 B base operating block; `182..194` = 13 B startup banner (`+0` = `startup_message_flags`: bits 3..0 = hold seconds, bit 7 = flashing indicator + 5 s hold; `+1..10` = 10-char callsign/name; `+11..12` = 2-byte packed-BCD startup supply voltage `VDD`); `195..378` = 184 B scope block.
- **`0x71` (100 B, no base):** Version Info screen — `0..16` = 17-char header, `20..39` = line 1 (20 chars), `40..59` = line 2 (20 chars), `60..79` = line 3 (20 chars); bytes `17..19` and `80..99` unread.
- **`0x72` (240 B):** `0..181` = 182 B base block; `182..239` = 58 B Service Alignment `ADJ` block (`+0` = flags: bit 0 selected row `0..1`, bit 3 invert; `+1` = pad; `+2..29` = row 0 as 5-char + 17-char + 3 B gap + 3-char; `+30..57` = row 1, same layout).
- **`0x74` (1 B, no base):** LCD/LED hardware test (`0x00` = black/off, `0x01` = white/on).
- **`0x76` (1 B, no base):** `WRITE MODE` screen; bits 7..5 set the three status LEDs.

## Feasibility evaluation: building an alternative (ESP32-class) control head

### Overall verdict: **Highly feasible**

The FT-891's split architecture is unusually friendly to a custom replacement control head:

1. **Clean functional boundary:** All RF, IF, DSP audio, FRAM settings, CAT USB, microphone jack, internal speaker, CW key jack, and tuner interfaces live on the **main chassis**. The control head carries only human interface controls, indicators, and display rendering.
2. **Rich structured wire data:** Because MAIN streams semantic fields rather than raw LCD pixels, a custom head can render a high-resolution color TFT/OLED dashboard (large frequency readout, simultaneous S/PO/SWR/ALC/ID/VDD gauges, waterfall history built from the 151-bin `0x21` scope frames, readable full-width menus, and custom softkey labels) without reverse-engineering bitmaps or modifying stock MAIN.
3. **Standard UART hardware:** Any ESP32 (`ESP32`, `ESP32-S3`, `ESP32-C6`) or STM32/RP2040 hardware UART supports 115,200 8N2 natively with DMA/interrupt buffering.
4. **Offline prototyping today:** [RadioSim](../sim/README.md) already executes stock `MAIN 01-10` with its real `SCI5` UART state machine (`sim/core/ft891_board.c`), so a custom head's parser, ACK loop, input encoder, and display renderer can be tested end-to-end against real MAIN firmware before ever wiring up a physical radio.

### What works out of the box with untouched stock MAIN `01-10`

- Full replacement display for all 11 screens (operating, spectrum scope + waterfall history computed on the head, numbered menus, memory/QMB lists, alpha-tag editor, band/mode/meter/AGC/F-LIST grids, version info, alignment).
- All 13 panel pushbuttons, `MAIN` VFO dial (`enc1`), `MULTI` knob (`enc2`), `RF/SQL` encoder (`enc3`), and `AF` gain (`AN0` — can be driven from a pot, rotary encoder, or touch slider).
- Instant compatibility with existing MAIN display-extension patches (`voltmeter` in `0x20` bytes `180..181`, `dual-tx-meter` in `168..169`) without needing stock PANEL firmware at all.
- Custom head firmware version reporting in Menu `18-03 LCD VERSION` via valid packed-BCD bytes in `0xf0`.
- **Network / wireless remote control heads:** Possible over Wi-Fi/Ethernet/BLE, **provided a small local proxy MCU stays wired at the radio end** to handle the `< 5 ms` ACK turnaround locally and forward decoded state/events over the network. Never bridge raw UART frames across Wi-Fi and wait for a remote ACK.

### Adding extra knobs and buttons: three integration tiers

Because stock MAIN's `0xe0`/`0xe1` protocol only defines the stock 13 keys, 3 encoders, and 1 ADC channel, extra physical controls (dedicated CW speed, TX power, WIDTH, SHIFT, NOTCH, band buttons, macro keys) can be integrated at three levels:

| Tier | Wiring / Firmware | How extra controls work | Pros & Cons |
| --- | --- | --- | --- |
| **Tier 1: Panel UART only (stock MAIN)** | Head cable only; stock MAIN `01-10` | ESP32 translates extra buttons/knobs into synthesized stock `0xe0`/`0xe1` UI sequences (e.g., open `[BAND]` grid + step + confirm). | Zero body changes, single cable. Fragile for deep parameters because sequences depend on current modal screen state. |
| **Tier 2: Hybrid Panel UART + CAT (stock MAIN) *(recommended)*** | Head cable + second link to rear USB/CAT (`SCI4`) | Panel UART handles real-time display, 151-bin scope, S/TX meters, VFO dial, AF/RF-SQL, and stock buttons; **CAT** (`EX`, `PC`, `KS`, `SH`, `IS`, `BP`, `NR`, `NB`, `MD`, `FA`/`FB`, `BY`/`RI`) handles dedicated knobs and direct one-touch buttons statelessly. | **Best starting point.** Zero MAIN firmware edits, works on every hardware revision (including `EDSP-UNIT` rev 5), and gives stateless direct control over nearly every radio parameter. Requires routing a second wire (or USB-UART bridge) to the rear CAT port. |
| **Tier 3: Extended Panel Protocol (+ MAIN patch)** | Head cable only; patched MAIN `01-10` | Repurpose unused `0xe0` byte `5` or add a new head→MAIN opcode (e.g., `0xe2`) in MAIN's `vector_rxi5` / `panel_rx_dispatch`, plus extra telemetry in unused `0x20` padding bytes (`15`, `77..79`, `170..179`). | Cleanest single-cable hardware and can expose non-CAT internal state (e.g., simultaneous PO/SWR/ALC/ID/VDD). Requires maintaining a custom MAIN firmware patch. |

### Architecture and firmware design constraints for an ESP32 head

1. **Hardwired `[PWR/LOCK]` signal:** `[PWR/LOCK]` is **not** carried on the UART. The custom head must provide a momentary pushbutton (or open-drain FET/optocoupler controlled by the head) wired to the separation cable's power-switch line (`MAIN Port 1 bit 3` / `IRQ3`) to power the body on and off and toggle `LOCK`.
2. **Real-time `< 5 ms` ACK budget:** On ESP32, dedicate a high-priority FreeRTOS task (pinned to a core separate from LVGL/display SPI DMA and Wi-Fi) or UART event/ISR handler exclusively to `SCI5` framing and `0x06` ACK generation. A 386-byte `0x40` frame takes ~37 ms to arrive; once the checksum matches, enqueue `0x06` immediately and hand a copy of the decoded payload to the UI task asynchronously.
3. **Fast boot (< 5 s):** Initialize the UART and start sending `0xf0` immediately on boot — before slow display init, filesystem mount, or Wi-Fi connection — so MAIN never times out into the 19,200 baud update bridge (`0x026310`). Re-send `0xf0` every ~30 ms until `0x06` arrives.
4. **RF quietness / EMI discipline (HF radio!):** Putting an ESP32, switching buck regulator, and high-speed SPI/RGB display bus directly on the front of an HF transceiver risks birdies and wideband hash on HF bands.
   - Keep Wi-Fi and Bluetooth **powered off by default** during HF operation (or make wireless an explicit toggle).
   - Use low-noise linear/LDO regulation (or well-filtered/shielded buck conversion) for the MCU/display, series damping resistors on display clock/data lines, and solid ground return + RF shielding behind the display PCB.
5. **Firmware updates & serviceability:**
   - **MAIN updates:** Rear `PGM` switch talks directly to MAIN's mask-ROM loader without needing any control head.
   - **DSP updates:** Entering `DSP WRITE MODE` requires holding `[F]+[C]` at boot; a custom head can support this via a service menu option that sends `[F]+[C]` in `0xf0` and recognizes unframed `0x5a 0x5a` / `0x55`.
   - **Stock head as fallback:** Keep the original Yaesu control head for factory reset/service verification or resale.

## Hardware and bench verification checklist

Before wiring an ESP32 or custom PCB to a physical FT-891, verify each of the following **`bench`-unverified** hardware items using Yaesu's *FT-891 Technical Supplement* (`EH065H90D`), a multimeter, and an oscilloscope / logic analyzer on a live stock radio:

1. **Connector mechanicals and exact pinout (`UNPROVEN`):** Verify every pin on the front chassis connector and 6-pin modular separation cable (`YSK-891`): `MAIN TXD (SCI5)` → `PANEL RXD (SCI4)`, `PANEL TXD (SCI4)` → `MAIN RXD (SCI5)`, `PSW` (`[PWR/LOCK]` → MAIN `P13`), power supply rail, `GND`, and any sixth control/detect line.
2. **UART logic levels & protection (`UNPROVEN`):** Measure the idle and active voltages on both `TXD`/`RXD` lines with an oscilloscope. **ESP32 GPIOs are 3.3 V only and are not 5 V tolerant** — if the FT-891 inter-board UART runs at 5 V (or has 5 V pull-ups), proper level shifting and series current-limiting / ESD protection are mandatory to avoid damaging either the ESP32 or MAIN's Renesas `R5F61653R`.
3. **Power rail voltage, switching, and current budget (`UNPROVEN`):** Measure the head supply rail voltage in standby vs powered-on (`PON` `PH6`), check whether it is regulated or raw battery/8 V/5 V, and verify how much current the MAIN board regulator/trace can safely supply before powering a high-brightness TFT and ESP32 (which can draw 150–400 mA peaks).
4. **Live wire capture (`UNPROVEN`):** Capture a stock boot (`0xf0` → `0x06` → `0x70` → `0x06` → `0x20`), key press (`0xe0` → `0x06`), dial turn (`0xe1`), LED update (`0x31` → `0x06`), and power-off (`IRQ0` / rail drop) on a logic analyzer to confirm exact baud rate (`115,200 8N2`), exact startup ramp delay after `PON`, and inter-frame spacing.
5. **Unverified discrete signals (`UNPROVEN`):**
   - Confirm the schematic function of `0xe0` byte `4` bit `0` (`PANEL 0xfffba2` bit 4 → inverted `MAIN io_pmdr` bit 4) and `op_screen_mode_flags` bit `0` (`PANEL io_p1dr` bit 3).
   - Confirm the physical color mapping of `0x31` payload bits `7`, `6`, `5` (`PANEL 0xfffba6` bits `5`, `6`, `7`) on the stock RGB status LED.
6. **HF noise floor check (`bench`):** Compare the radio's S-meter / receiver noise floor across 160 m–6 m on a dummy load and antenna with the stock head vs. the custom head powered on (display active, Wi-Fi off vs. on).

## Related documentation

- [PANEL 01-01 firmware](panel.md) — PANEL startup, input scan, LCD renderer, fonts, and ROM tables.
- [MAIN 01-10 core runtime architecture](main-architecture.md#main--panel-serial-link-and-screen-builders-panel-linktsv-panel-screenstsv) — MAIN's SCI5 task, screen builders, and update bridge.
- [`0x20` operating-frame contract](studies/panel-frame20.md) — CPU-verified end-to-end RAM/wire mapping and patch padding slots.
- [Stock operating LCD layout](studies/panel-operating-lcd.md) — Visual map of stock `0x20` regions, badges, and overlays.
- [PANEL firmware-update relay](panel-relay.md) — Why the 19,200 8N2 update bridge behaves differently from normal 115,200 8N2 operation.
- [MAIN CAT commands](cat.md) — Direct parameter commands available for Tier 2 hybrid custom heads.
