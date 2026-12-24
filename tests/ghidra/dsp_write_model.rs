//! Exercise the mock's receiver, not a second copy of its opcode ranges.

use std::io::{self, Write};
use std::process::ExitCode;

use ft891_sim_core::dsp_mock::DspMock;

fn main() -> ExitCode {
    let mut out = [0u8; 128];
    for (op, slot) in out.iter_mut().enumerate() {
        let mut dsp = DspMock::new();
        dsp.rx_byte(op as u8);
        dsp.rx_byte(0x5a);
        dsp.rx_byte(0xa5);
        let Some(ack) = dsp.pop_tx() else {
            return ExitCode::from(1);
        };
        let val = dsp.state.regs[op];
        if ack != 0x06 || (val != 0 && val != 0xa55a) {
            return ExitCode::from(1);
        }
        *slot = u8::from(val == 0xa55a);
    }
    if io::stdout().write_all(&out).is_err() {
        return ExitCode::from(1);
    }
    ExitCode::SUCCESS
}
