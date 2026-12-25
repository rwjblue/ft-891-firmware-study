//! Test-only wire clock for `verify-panel-bridge.ts`. Boot normally, then run
//! MAIN alone: the board's normal slice pump queues input and immediately frees
//! TDR. Neither behavior can test a polled receiver for overrun.
//!
//! Compiled as a standalone Rust CLI binary linked against `ft891_sim_core`
//! and driven over line-oriented stdin/stdout RPC.

use std::io::{self, BufRead, BufReader, BufWriter, Write};

use ft891_sim_core::board::{Board, FLASH_SIZE, RAM_BASE, Sci};
use ft891_sim_core::h8sx::H8sxStatus;

const TDRE: u8 = 0x80;
const RDRF: u8 = 0x40;
const ORER: u8 = 0x20;
const TEND: u8 = 0x04;
const BIT: u32 = 16;

struct BridgeState {
    board: Box<Board>,
    ready: Box<Board>,
}

fn polled(s: &Sci) -> bool {
    s.smr == 8 && s.brr == 0x23 && s.scr == 0x30 && s.scmr == 0xf2 && (s.ssr & 0xf8) == TDRE
}

impl BridgeState {
    fn boot(main_slice: &[u8], peer_slice: &[u8]) -> Result<Self, i32> {
        if main_slice.len() != FLASH_SIZE {
            return Err(-1);
        }
        let mut board = Board::new_boxed();
        board.load_main_flash(main_slice);
        board.load_panel_flash(peer_slice);
        board.reset();
        if board.step_ms(7000).is_err() {
            return Err(-1);
        }
        if (board.main_mcu.ram[(0x00ff_204c - RAM_BASE) as usize] & 2) == 0 {
            return Err(-2);
        }
        if !polled(&board.main_sci4) {
            return Err(-3);
        }
        if !polled(&board.main_sci5) {
            return Err(-4);
        }
        let ready = Box::new((*board).clone());
        Ok(Self { board, ready })
    }

    /// One tick = 1/16 nominal bit. `period` is the spacing of completed
    /// incoming characters. `lead` varies when TDRE returns relative to the
    /// end of the outgoing frame. No timer interrupts, clock jitter, or USB
    /// model.
    fn burst(
        &mut self,
        frame_slice: &[u8],
        period: u32,
        lead: u32,
        from_host: bool,
        one_stop_tx: bool,
    ) -> (i32, u32, u32) {
        if period == 0 {
            return (-1, 0, 0);
        }
        let len = frame_slice.len() as u32;
        (*self.board).clone_from(&self.ready);

        let tx_ticks: u32 = (if one_stop_tx { 10 } else { 11 }) * BIT;
        let mut sent: u32 = 0;
        let mut end: u32 = 0;
        let mut ovr: u32 = 0;
        let mut err: u32 = 0;

        let total_ticks = (len + 6) * 11 * BIT;
        for t in 0..total_ticks {
            if t % period == 0 && t / period < len && ovr == 0 {
                let idx = (t / period) as usize;
                let inp = if from_host {
                    &mut self.board.main_sci4
                } else {
                    &mut self.board.main_sci5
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
                let out = if from_host {
                    &mut self.board.main_sci5
                } else {
                    &mut self.board.main_sci4
                };
                if out.tx_busy && t + lead >= end {
                    if out.tx_count != 1 || sent >= len || out.tdr != frame_slice[sent as usize] {
                        return (-1, ovr, err);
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
                if self.board.main_cpu.pc == 0x263e8 {
                    err = 1;
                }
                if self.board.step_main_insn() != H8sxStatus::Ok {
                    return (-2, ovr, err);
                }
            }
        }
        (sent as i32, ovr, err)
    }
}

fn decode_hex_token(tok: &str) -> Result<Vec<u8>, &'static str> {
    if tok == "-" {
        return Ok(Vec::new());
    }
    let bytes = tok.as_bytes();
    if !bytes.len().is_multiple_of(2) {
        return Err("odd hex length");
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let hi = hex_nibble(pair[0])?;
        let lo = hex_nibble(pair[1])?;
        out.push((hi << 4) | lo);
    }
    Ok(out)
}

fn hex_nibble(b: u8) -> Result<u8, &'static str> {
    match b {
        b'0'..=b'9' => Ok(b - b'0'),
        b'a'..=b'f' => Ok(b - b'a' + 10),
        b'A'..=b'F' => Ok(b - b'A' + 10),
        _ => Err("invalid hex digit"),
    }
}

fn parse_u32(tok: Option<&str>) -> Result<u32, &'static str> {
    tok.ok_or("missing u32")?.parse::<u32>().map_err(|_| "invalid u32")
}

fn parse_bool(tok: Option<&str>) -> Result<bool, &'static str> {
    match tok.ok_or("missing bool")? {
        "0" | "false" => Ok(false),
        "1" | "true" => Ok(true),
        _ => Err("invalid bool"),
    }
}

fn main() -> io::Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = BufWriter::new(stdout.lock());
    let mut state: Option<BridgeState> = None;
    let mut line = String::new();

    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(cmd) = parts.next() else {
            continue;
        };
        match cmd {
            "BOOT" => {
                let main_res = parts.next().ok_or("missing main_hex").and_then(decode_hex_token);
                let peer_res = parts.next().ok_or("missing peer_hex").and_then(decode_hex_token);
                match (main_res, peer_res) {
                    (Ok(main_bytes), Ok(peer_bytes)) => match BridgeState::boot(&main_bytes, &peer_bytes) {
                        Ok(s) => {
                            state = Some(s);
                            writeln!(writer, "OK 0")?;
                        }
                        Err(rc) => {
                            writeln!(writer, "OK {rc}")?;
                        }
                    },
                    (Err(e), _) | (_, Err(e)) => {
                        writeln!(writer, "ERR {e}")?;
                    }
                }
            }
            "BURST" => {
                let parsed = (
                    parse_u32(parts.next()),
                    parse_u32(parts.next()),
                    parse_bool(parts.next()),
                    parse_bool(parts.next()),
                    parts.next().ok_or("missing frame_hex").and_then(decode_hex_token),
                );
                match parsed {
                    (Ok(period), Ok(lead), Ok(from_host), Ok(one_stop_tx), Ok(frame)) => {
                        match state.as_mut() {
                            Some(s) => {
                                let (sent, ovr, err) =
                                    s.burst(&frame, period, lead, from_host, one_stop_tx);
                                writeln!(writer, "BURST {sent} {ovr} {err}")?;
                            }
                            None => {
                                writeln!(writer, "BURST -1 0 0")?;
                            }
                        }
                    }
                    (Err(e), _, _, _, _)
                    | (_, Err(e), _, _, _)
                    | (_, _, Err(e), _, _)
                    | (_, _, _, Err(e), _)
                    | (_, _, _, _, Err(e)) => {
                        writeln!(writer, "ERR {e}")?;
                    }
                }
            }
            "QUIT" => {
                writeln!(writer, "OK")?;
                writer.flush()?;
                break;
            }
            _ => {
                writeln!(writer, "ERR unknown command {cmd}")?;
            }
        }
        writer.flush()?;
    }
    Ok(())
}
