# MAIN 01-10 front-panel key dispatcher (`key_dispatch_hook`)

This study reconstructs and CPU-verifies MAIN `01-10`'s 3-state front-panel key state machine (`key_dispatch_hook`, `0x00ce82`–`0x00d013`, 388 bytes) together with `inline_switch_dispatch` (`0x02a6aa`–`0x02a6c7`, 30 bytes). Both [`menu-favorites`](https://github.com/rwjblue/ft-891-patches) and composable multi-patch key-dispatch hooks target the four event sites inside this routine (`0x00cf28`, `0x00cf72`, `0x00cf8c`, `0x00cfa2`).

## What is verified (`cpu` evidence)

The original C99 behavioral model in [`c/key_dispatch.c`](../../c/key_dispatch.c) (header [`c/key_dispatch.h`](../../c/key_dispatch.h)) was differentially executed against the real stock H8SX bytes of `key_dispatch_hook` and `inline_switch_dispatch` from `AH065_M_V0110.bin` in GNU H8 simulator (`h8300-elf-run`) via [`ft891study/keydispatchsim.py`](../../ft891study/keydispatchsim.py):

- **1,091 differential vectors** across all three states (`0`, `1`, `2`) plus out-of-range states (`3`, `4`, `255`), every guard/event flag combination, hold timer boundaries (`0`, `1`, `2`, `200`), teardown flag masks, and simulated hook suppress side-effects matched **bit-for-bit** across all 11 RAM bytes and the exact ordered sequence of up to 14 callee invocations.
- Every callee stub intentionally clobbers caller-saved registers `ER0`–`ER3` on return, and the harness asserts stack-pointer balance after every vector.

Run the offline host C tests (no firmware required):

```sh
mise run test-c
```

Run the full differential H8SX stock-binary verification against a local decoded `AH065_M_V0110.bin`:

```sh
mise -E h8 -E sim run test-key-dispatch -- --main /path/to/AH065_M_V0110.bin
```

## State machine (`key_dispatch_state`, `0xff2408`)

Every call first runs `key_debounce` (`0x00d014`) and `key_edge_scan` (`0x00d0bc`), then dispatches via `inline_switch_dispatch` (`0x02a6aa`) on `key_dispatch_state`:

| State | Meaning | Transitions & callees |
| ---: | --- | --- |
| `0` | Idle (no key held) | Requires `boot_link_ready_flags` (`0xff200e`) bit 3 = 1, `quick_dial_rounding_flags` (`0xff201c`) bit 7 = 0, `key_event_flags` (`0xff200f`) bit 3 (edge) = 1, and bit 2 (all released) = 0. Calls `cw_spot_stop_if_active` (`0x00a5e6`) and `multi_knob_clear_temp_toast` (`0x00be0a`). If `key_event_flags` bit 1 (multi-key) is set, enters state `2` and returns without dispatching press. Otherwise arms `key_hold_timer` (`0xff240b`) = `200`, enters state `1`, latches `cw_beacon_and_ui_flags` (`0xff201d`) bit 1 into bit 0, calls `cw_beacon_stop` (`0x02ac44`), latches `active_key_code` (`0xff2409`) = `key_scan_code` (`0xff240a`), clears `key_event_flags` bit 0 (suppress), and tail-jumps to `key_press_dispatch` (`0x00d23c`). |
| `1` | Single key held | **On edge (`key_event_flags` bit 3 = 1):** If bit 1 (multi-key) is set, transitions to state `2` and tail-jumps to `key_multi_press_dispatch` (`0x00d46c`) only if bit 0 (suppress) is clear. Else if bit 2 (all released) is set: if bit 0 is already set, jumps directly to teardown (`0x00cfd2`); otherwise calls `key_short_release_dispatch` (`0x00d2c8`) when `key_hold_timer != 0`, clears `key_event_flags` bit 7, calls `key_final_release_dispatch` (`0x00d4f8`) if bit 0 is still clear, and runs teardown. **Without edge (bit 3 = 0):** If bit 0 is clear and the 5 ms tick pulse (`0xff200d` bit 1) is set, decrements `key_hold_timer` from `1..200` (tail-jumping to `key_long_hold_dispatch` `0x00d354` on the `1 → 0` transition) or tail-jumps to `key_repeat_hold_dispatch` (`0x00d3e0`) once already `0`. |
| `2` | Multi-key / wait all-released | Waits until `key_event_flags` bit 3 (edge) = 1 and bit 2 (all released) = 1, then clears `key_event_flags` bit 7, calls `key_final_release_dispatch` (`0x00d4f8`) if bit 0 is clear, and runs teardown. |
| `>= 3` | Out of range | `inline_switch_dispatch` returns immediately after `key_debounce` + `key_edge_scan`. |

**Teardown (`0x00cfd2`–`0x00d012`):** Clears `quick_dial_rounding_flags` bit 4 (`0xff201c`), `rx_audio_mute_flags` bits 3..2 (`0xff2015`), `tx_band_and_1750_flags` bit 1 (`0xff201b`), and `key_event_flags` bit 6 (`0xff200f`); calls `cw_spot_stop_if_active` (`0x00a5e6`), `atas_manual_drive_stop` (`0x01e566`), `apo_timer_reset` (`0x02afd8`), and `txw_clear_if_active` (`0x00a182`); resets `key_dispatch_state = 0`.

## Verified hook-point contracts

All four patch/dispatcher hook sites sit cleanly inside `key_dispatch_hook`:

| Hook address | Stock instruction | Target | Contract verified in H8SX sim |
| --- | --- | --- | --- |
| `0x00cf28` | `jmp @0x00d23c:24` | `key_press_dispatch` | Tail jump; `active_key_code` (`0xff2409`) already latched, `key_event_flags` bit 0 cleared, `key_hold_timer = 200`, `key_dispatch_state = 1`. Caller expects only balanced `ER7`. |
| `0x00cf72` | `jmp @0x00d354:24` | `key_long_hold_dispatch` | Tail jump on `key_hold_timer` `1 → 0` transition (200th 5 ms tick) when `key_event_flags` bit 0 is clear. Caller expects only balanced `ER7`. |
| `0x00cf8c` | `jmp @0x00d46c:24` | `key_multi_press_dispatch` | Tail jump after transitioning `key_dispatch_state = 2` on a multi-key edge from state `1` when `key_event_flags` bit 0 is clear. Caller expects only balanced `ER7`. |
| `0x00cfa2` | `jsr @0x00d2c8:24` | `key_short_release_dispatch` | Call when releasing from state `1` with `key_hold_timer != 0` and `key_event_flags` bit 0 clear. No registers are read after return; setting `key_event_flags |= 1` inside the hook suppresses `key_final_release_dispatch` (`0x00d4f8`) while still clearing `key_event_flags` bit 7 and running full teardown. |

### Subtle `key_event_flags` bit-0 (`suppress`) asymmetry

The differential H8SX proof confirms a subtle asymmetry between setting `key_event_flags |= 1` **before** release vs **inside** `key_short_release_dispatch`:

- **Asynchronous suppress before release (e.g., `[F]` held + `MULTI` knob turned):** While in state `1`, bit 0 stops `key_hold_timer` from decrementing (so `key_long_hold_dispatch` and `key_repeat_hold_dispatch` never fire) and blocks `key_multi_press_dispatch` if a second key is pressed. When `[F]` is released in state `1`, stock branches directly from `0x00cf90` to teardown (`0x00cfd2`), skipping `key_short_release_dispatch`, `bclr #7` on `key_event_flags`, and `key_final_release_dispatch`, while still clearing `key_event_flags` bit 6 and resetting `key_dispatch_state = 0`.
- **In-hook suppress during `key_short_release_dispatch` (at `0x00cfa2`):** Execution continues to `0x00cfbc`, which clears `key_event_flags` bit 7 first and then re-checks bit 0 at `0x00cfc4`, skipping `key_final_release_dispatch` before running teardown.

## What this does not prove

This harness stubs the 14 stock callees (`key_debounce`, `key_edge_scan`, the six `key_*_dispatch` handlers, and cleanup helpers) to isolate `key_dispatch_hook` itself, and does not run on physical hardware (`bench = 0`).
