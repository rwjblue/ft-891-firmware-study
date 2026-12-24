//! Test-only wire clock for `verify_panel_bridge.py`. Boot normally, then run
//! MAIN alone: the board's normal slice pump queues input and immediately frees
//! TDR. Neither behavior can test a polled receiver for overrun.

use std::ffi::{c_int, c_uint};
use std::slice;
use std::sync::Mutex;

use ft891_sim_core::board::{Board, FLASH_SIZE, RAM_BASE, Sci};
use ft891_sim_core::h8sx::H8sxStatus;

const TDRE: u8 = 0x80;
const RDRF: u8 = 0x40;
const ORER: u8 = 0x20;
const TEND: u8 = 0x04;
const BIT: u32 = 16;

struct BridgeState {
    board: Box<Board>,
    ready: Option<Box<Board>>,
}

static STATE: Mutex<Option<BridgeState>> = Mutex::new(None);

fn polled(s: &Sci) -> bool {
    s.smr == 8 && s.brr == 0x23 && s.scr == 0x30 && s.scmr == 0xf2 && (s.ssr & 0xf8) == TDRE
}

/// # Safety
/// `main_image` must point to `FLASH_SIZE` readable bytes and `peer` must point
/// to `peer_len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bridge_boot(
    main_image: *const u8,
    peer: *const u8,
    peer_len: usize,
) -> c_int {
    if main_image.is_null() || (peer.is_null() && peer_len > 0) {
        return -1;
    }
    let main_slice = unsafe { slice::from_raw_parts(main_image, FLASH_SIZE) };
    let peer_slice = if peer_len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(peer, peer_len) }
    };

    let mut board = Board::new_boxed();
    board.load_main_flash(main_slice);
    board.load_panel_flash(peer_slice);
    board.reset();
    if board.step_ms(7000).is_err() {
        return -1;
    }
    if (board.main_mcu.ram[(0x00ff_204c - RAM_BASE) as usize] & 2) == 0 {
        return -2;
    }
    if !polled(&board.main_sci4) {
        return -3;
    }
    if !polled(&board.main_sci5) {
        return -4;
    }
    let ready = Box::new((*board).clone());
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some(BridgeState {
        board,
        ready: Some(ready),
    });
    0
}

/// One tick = 1/16 nominal bit. `period` is the spacing of completed incoming
/// characters. `lead` varies when TDRE returns relative to the end of the
/// outgoing frame. No timer interrupts, clock jitter, or USB model.
///
/// # Safety
/// `frame` must point to `len` readable bytes, and `overrun` and `error_path`
/// must be valid, non-null writable pointers.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn bridge_burst(
    frame: *const u8,
    len: c_uint,
    period: c_uint,
    lead: c_uint,
    from_host: c_int,
    one_stop_tx: c_int,
    overrun: *mut c_uint,
    error_path: *mut c_uint,
) -> c_int {
    if overrun.is_null() || error_path.is_null() || (frame.is_null() && len > 0) || period == 0 {
        return -1;
    }
    let frame_slice = if len == 0 {
        &[]
    } else {
        unsafe { slice::from_raw_parts(frame, len as usize) }
    };

    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(state) = guard.as_mut() else {
        return -1;
    };
    let Some(ready) = state.ready.as_deref() else {
        return -1;
    };

    let board = &mut state.board;
    (**board).clone_from(ready);

    let tx_ticks: u32 = (if one_stop_tx != 0 { 10 } else { 11 }) * BIT;
    let mut sent: u32 = 0;
    let mut end: u32 = 0;
    let mut ovr: u32 = 0;
    let mut err: u32 = 0;

    let total_ticks = (len + 6) * 11 * BIT;
    for t in 0..total_ticks {
        if t % period == 0 && t / period < len && ovr == 0 {
            let idx = (t / period) as usize;
            let inp = if from_host != 0 {
                &mut board.main_sci4
            } else {
                &mut board.main_sci5
            };
            if (inp.ssr & RDRF) != 0 {
                inp.ssr |= ORER;
                ovr = (idx as u32) + 1;
            } else {
                inp.rdr = frame_slice[idx];
                inp.ssr |= RDRF;
            }
        }
        {
            let out = if from_host != 0 {
                &mut board.main_sci5
            } else {
                &mut board.main_sci4
            };
            if out.tx_busy && t + lead >= end {
                if out.tx_count != 1 || sent >= len || out.tdr != frame_slice[sent as usize] {
                    unsafe {
                        *overrun = ovr;
                        *error_path = err;
                    }
                    return -1;
                }
                sent += 1;
                out.tx_head = out.tx_tail;
                out.tx_count = 0;
                out.tx_busy = false;
                out.ssr |= TDRE;
                end = t.max(end) + tx_ticks;
            }
            if t >= end && !out.tx_busy {
                out.ssr |= TEND;
            }
        }
        // Same nominal instruction budget as RadioSim (~11.06 M/s).
        for _ in 0..36 {
            if board.main_cpu.pc == 0x263e8 {
                err = 1;
            }
            if board.step_main_insn() != H8sxStatus::Ok {
                unsafe {
                    *overrun = ovr;
                    *error_path = err;
                }
                return -2;
            }
        }
    }
    unsafe {
        *overrun = ovr;
        *error_path = err;
    }
    sent as c_int
}
