// Run MAIN 01-10's GPIO update through the inline PTT switch and return.
// The Python driver supplies a digest-checked stock image on stdin.

use std::io::{self, Read};
use std::process;

use ft891_sim_core::h8sx::{self, H8sxBus, H8sxCpu, H8sxStatus};

const UPDATE: u32 = 0x280dc;
const TABLE: u32 = 0x28342;
const RETURN_PC: u32 = 0x60000;
const STACK: u32 = 0xffc000;
const MODE: u32 = 0xff2070;
const MODE_ATT: u32 = MODE + 4;
const MODE_PREAMP: u32 = MODE + 6;
const CACHE: u32 = 0xff2014;
const TIMER: u32 = 0xff23d3;
const PD: u32 = 0xffff5c;
const PH: u32 = 0xfffba4;
const PM: u32 = 0xffee51;
// VFO input bits at 0xff2074 (rf_attenuator_flags) and 0xff2076 (preamp_and_tag_flags):
//   bit 0 of 0xff2074: ATT ON (RA01) vs ATT OFF (RA00)
//   bit 1 of 0xff2076: AMP1 ON / IPO OFF (PA01) vs AMP1 OFF / IPO ON (PA00)
const OPT_ATT: u8 = 0x01;
const OPT_AMP_ON: u8 = 0x02;
// Port D (0xffff5c) output masks:
const PD_CTCSS_LPF: u8 = 0x04;
const PD_LAMP: u8 = 0x08;
const AM: u8 = 0x10;
const FM: u8 = 0x20;
const PD_ATT: u8 = 0x40;
const PD_AMP1: u8 = 0x80;
const PD_ATT_IPO_MASK: u8 = PD_ATT | PD_AMP1;
const STACK_SIZE: usize = 64;
const IMAGE_SIZE: usize = RETURN_PC as usize;

// Stock MAIN 01-10 collapses the four operator (ATT, IPO) states onto three
// (PD6=ATT, PD7=AMP1) outputs and never holds (0, 0) steady:
//   ATT=0, AMP=1 (normal RX / AMP1 ON) -> PD6=0, PD7=1 (0x80)
//   ATT=0, AMP=0 (IPO-only)            -> PD6=1, PD7=1 (0xc0)
//   ATT=1, AMP=1 (ATT-only)            -> PD6=1, PD7=1 (0xc0)
//   ATT=1, AMP=0 (ATT + IPO)           -> PD6=1, PD7=0 (0x40)
fn att_ipo_port_d(att_on: bool, amp_on: bool) -> u8 {
    if !att_on && amp_on {
        return PD_AMP1; // normal RX: (0, 1)
    }
    if att_on && !amp_on {
        return PD_ATT; // ATT + IPO: (1, 0)
    }
    PD_ATT | PD_AMP1 // IPO-only or ATT-only: (1, 1)
}

struct Trial<'a> {
    image: &'a [u8],
    stack: [u8; STACK_SIZE],
    mode: u8,
    controls: u8,
    menu: u8,
    options: u8,
    cache: u8,
    timer: u8,
    pd: u8,
    ph: u8,
    pm: u8,
    writes: [u8; 8],
    nd: u32,
    nh: u32,
    nm: u32,
    nc: u32,
    nt: u32,
    modes: u32,
    reads: u32,
    index: u32,
    substitute: Option<u8>,
}

impl<'a> Trial<'a> {
    fn new(image: &'a [u8]) -> Self {
        Self {
            image,
            stack: [0; STACK_SIZE],
            mode: 0,
            controls: 0,
            menu: 0,
            options: 0,
            cache: 0,
            timer: 0,
            pd: 0,
            ph: 0,
            pm: 0,
            writes: [0; 8],
            nd: 0,
            nh: 0,
            nm: 0,
            nc: 0,
            nt: 0,
            modes: 0,
            reads: 0,
            index: 0,
            substitute: None,
        }
    }
}

fn unexpected(addr: u32) -> ! {
    eprintln!("Unexpected GPIO access at {addr:#x}");
    process::exit(1);
}

impl H8sxBus for Trial<'_> {
    fn read8(&mut self, addr: u32) -> u8 {
        if (TABLE..TABLE + 12).contains(&addr) {
            self.reads += 1;
            self.index = addr - TABLE;
            if let Some(sub) = self.substitute {
                return sub;
            }
        }
        if (addr as usize) < self.image.len() {
            return self.image[addr as usize];
        }
        let stack_base = STACK - STACK_SIZE as u32;
        if (stack_base..STACK).contains(&addr) {
            return self.stack[(STACK - addr - 1) as usize];
        }
        match addr {
            PD => self.pd,
            PH => self.ph,
            PM => self.pm,
            CACHE => self.cache,
            MODE => {
                self.modes += 1;
                self.mode
            }
            MODE_ATT | MODE_PREAMP | 0xff204e | 0xff2052 | 0xff8e09 => self.options,
            0xff8d9e => self.menu,
            0xff8d9f => !self.menu,
            0xff2055 => {
                if (self.controls & 1) != 0 {
                    0xff
                } else {
                    0x7f
                }
            }
            0xff2054 => {
                if (self.controls & 2) != 0 {
                    0xff
                } else {
                    0xef
                }
            }
            0xff2019 => {
                if (self.controls & 4) != 0 {
                    0xff
                } else {
                    0xfd
                }
            }
            0xff2011 => {
                if (self.controls & 8) != 0 {
                    0xff
                } else {
                    0xbf
                }
            }
            0xff2027 => {
                if (self.controls & 16) != 0 {
                    0xff
                } else {
                    0x7f
                }
            }
            _ => unexpected(addr),
        }
    }

    fn write8(&mut self, addr: u32, value: u8) {
        let stack_base = STACK - STACK_SIZE as u32;
        if (stack_base..STACK).contains(&addr) {
            self.stack[(STACK - addr - 1) as usize] = value;
        } else if addr == PD && self.nd < self.writes.len() as u32 {
            self.writes[self.nd as usize] = value;
            self.nd += 1;
            self.pd = value;
        } else if addr == CACHE {
            self.nc += 1;
            self.cache = value;
        } else if addr == TIMER {
            self.nt += 1;
            self.timer = value;
        } else if addr == PH {
            self.nh += 1;
            self.ph = value;
        } else if addr == PM {
            self.nm += 1;
            self.pm = value;
        } else {
            unexpected(addr);
        }
    }
}

fn ptt_bits(mode: u32, menu: u8) -> u8 {
    // The final switch uses the original ID, not the effective table index.
    if mode == 2 || mode == 3 {
        return if (menu & 8) == 0 {
            0
        } else if (menu & 4) != 0 {
            1
        } else {
            2
        };
    }
    let shift = if mode == 5 {
        2
    } else if mode < 6 {
        0
    } else if mode < 8 {
        4
    } else {
        6
    };
    let pair = (menu >> shift) & 3;
    if (pair & 2) != 0 {
        1
    } else if pair != 0 {
        2
    } else {
        0
    }
}

fn check(
    image: &[u8],
    mode: u32,
    controls: u32,
    seed: u32,
    opt: u32,
    substitute: Option<u8>,
) -> bool {
    let mut t = Trial::new(image);
    let mut effective = mode;
    if (controls & 7) != 0 || ((controls & 24) == 24 && mode != 3) {
        effective = 2;
    }
    let select = match substitute {
        Some(sub) => {
            if (sub & 128) != 0 {
                FM
            } else if (sub & 64) != 0 {
                AM
            } else {
                0
            }
        }
        None => {
            if effective == 5 {
                FM
            } else if effective == 4 {
                AM
            } else {
                0
            }
        }
    };
    t.substitute = substitute;
    t.mode = (mode | (opt & 0xf0)) as u8;
    t.controls = controls as u8;
    t.menu = opt as u8;
    // Sweep the other inputs in a different order than the menu byte.
    t.options = opt.wrapping_mul(13).wrapping_add(0x75) as u8;
    t.cache = (0xa0 | seed) as u8;
    t.ph = 0x55;
    t.pm = 0xa1;
    t.pd = ((seed << 4) | (opt & 0xcf)) as u8;
    let mut port = t.pd;
    let mut cpu = H8sxCpu::new();
    let reg_seed = if (seed & 1) != 0 { 0xa5a5_a5a5 } else { 0 };
    for reg in &mut cpu.er[..7] {
        *reg = reg_seed;
    }
    cpu.pc = UPDATE;
    cpu.er[7] = STACK - 4;
    h8sx::write32(&mut t, cpu.er[7], RETURN_PC);
    let mut switches = 0u32;
    let mut helpers = 0u32;
    for _ in 0..512 {
        if cpu.pc == RETURN_PC {
            break;
        }
        let pc = cpu.pc;
        if !(UPDATE..TABLE).contains(&pc)
            && !(0x26952..0x26996).contains(&pc)
            && !(0x2a6aa..0x2a6c8).contains(&pc)
        {
            return false;
        }
        if pc == 0x2695c || pc == 0x2a6aa {
            if (cpu.er[0] & 255) != mode {
                return false;
            }
            if pc == 0x2695c {
                helpers += 1;
            } else {
                switches += 1;
            }
        }
        if cpu.step(&mut t) != H8sxStatus::Ok {
            eprintln!("Unexpected H8 step at {pc:#x}");
            return false;
        }
    }
    let options = t.options;
    let att_on = (options & OPT_ATT) != 0;
    let amp_on = (options & OPT_AMP_ON) != 0;
    let front = att_ipo_port_d(att_on, amp_on);
    // Cache in synth_change_flags (0xff2014) stores bit 1 = PD6 (ATT), bit 0 = PD7 (AMP1).
    let cache = ((front & PD_ATT) >> 5) | ((front & PD_AMP1) >> 7);
    let changed = u32::from(cache != seed as u8);
    let target = front
        | select
        | if (options & 7) == 3 { PD_LAMP } else { 0 }
        | if (options & 16) != 0 { PD_CTCSS_LPF } else { 0 }
        | ptt_bits(
            mode,
            if mode == 4 || mode == 5 {
                t.menu
            } else {
                !t.menu
            },
        );
    // Port D bits are written one at a time in order 6, 7, 5, 4, 3, 2, 1, 0.
    // In particular, ATT+IPO (0x40) -> normal RX / AMP1 (0x80) clears PD6 first,
    // briefly emitting (PD6=0, PD7=0) = 0x00 at write 0 before setting PD7 at write 1.
    let initial_att_ipo = port & PD_ATT_IPO_MASK;
    const ORDER: [u32; 8] = [6, 7, 5, 4, 3, 2, 1, 0];
    for (i, &bit) in ORDER.iter().enumerate() {
        let mask = 1u8 << bit;
        port = (port & !mask) | (target & mask);
        if t.writes[i] != port {
            eprintln!(
                "Port D write {i}: got {:02x}, expected {port:02x}",
                t.writes[i]
            );
            return false;
        }
    }
    if initial_att_ipo == PD_ATT && front == PD_AMP1 && (t.writes[0] & PD_ATT_IPO_MASK) != 0 {
        eprintln!(
            "Expected transient (PD6=0,PD7=0) on ATT+IPO -> AMP1, got {:02x}",
            t.writes[0] & PD_ATT_IPO_MASK
        );
        return false;
    }
    cpu.pc == RETURN_PC
        && cpu.er[7] == STACK
        && helpers == 1
        && switches == 1
        && t.modes == 2
        && t.reads == 1
        && t.index == effective
        && t.nd == 8
        && t.pd == target
        && t.nh == 1
        && t.ph == (0x55 | (options & 0x80))
        && t.nc == 2 * changed
        && t.cache == (0xa0 | cache)
        && t.nm == changed
        && t.pm == (0xa1 | ((changed as u8) << 2))
        && t.nt == changed
        && t.timer == (14 * changed) as u8
}

fn main() {
    let mut image = Vec::with_capacity(IMAGE_SIZE + 1);
    if io::stdin()
        .take((IMAGE_SIZE + 1) as u64)
        .read_to_end(&mut image)
        .is_err()
        || image.len() != IMAGE_SIZE
    {
        process::exit(1);
    }
    let mut count = 0u32;
    for mode in 0..10u32 {
        for controls in 0..32u32 {
            for seed in 0..4u32 {
                for opt in 0..256u32 {
                    if !check(&image, mode, controls, seed, opt, None) {
                        eprintln!(
                            "GPIO mismatch: mode={mode} flags={controls} seed={seed} options={opt}"
                        );
                        process::exit(1);
                    }
                    count += 1;
                }
            }
        }
    }
    // Change only the supplied GPIO table read for AM and FM.
    for mode in 4..=5u32 {
        for pair in 0..4u8 {
            if !check(&image, mode, 0, 1, 0x96, Some((pair << 6) | 63)) {
                process::exit(1);
            }
        }
    }
    println!("MAIN 01-10 0x280dc: {count} GPIO trials and eight table controls passed");
}
