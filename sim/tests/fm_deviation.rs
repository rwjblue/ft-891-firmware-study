// MAIN 01-10 FM deviation: from both saved VFOs to the Port A clock edges.
// The driver validates the private image before passing it on stdin.

use std::io::{self, Read};
use std::process;

use ft891_sim_core::h8sx::{self, H8sxBus, H8sxCpu, H8sxStatus};

const ENTRY: u32 = 0x2be8c;
const RETURN_PC: u32 = 0x60000;
const STACK: u32 = 0xffc000;
const MODE: u32 = 0xff2070;
const LENGTH: usize = 90;
const LENGTH_U32: u32 = LENGTH as u32;
const SPLIT: u32 = 0xff8cd3;
const SYNTH: u32 = 0xff2012;
const WAIT: u32 = 0xff2011;
const CACHE: u32 = 0xff2450;
const WIDE: u32 = 0xff8c72;
const NARROW: u32 = 0xff8c73;
const PORT: u32 = 0xffff59;
const CLOCK: u8 = 0x20;
const DATA: u8 = 0x40;
const STACK_SIZE: usize = 64;
const IMAGE_SIZE: usize = RETURN_PC as usize;

struct Trial<'a> {
    image: &'a [u8],
    work: [u8; LENGTH],
    vfo: [[u8; LENGTH]; 2],
    stack: [u8; STACK_SIZE],
    split: u8,
    synth: u8,
    wait: u8,
    cache: u8,
    wide: u8,
    narrow: u8,
    port: u8,
    selected: u32,
    copied: u32,
    reads: u32,
    wide_reads: u32,
    narrow_reads: u32,
    cache_reads: u32,
    cache_writes: u32,
    port_reads: u32,
    port_writes: u32,
    order_writes: u32,
    delays: u32,
    tx_loads: u32,
    shifts: u32,
    synth_writes: u32,
    option_reads: u32,
    width_reads: u32,
    refresh_reads: u32,
    writes: [u8; 39],
}

impl<'a> Trial<'a> {
    fn new(image: &'a [u8]) -> Self {
        Self {
            image,
            work: [0; LENGTH],
            vfo: [[0; LENGTH]; 2],
            stack: [0; STACK_SIZE],
            split: 0,
            synth: 0,
            wait: 0,
            cache: 0,
            wide: 0,
            narrow: 0,
            port: 0,
            selected: 0,
            copied: 0,
            reads: 0,
            wide_reads: 0,
            narrow_reads: 0,
            cache_reads: 0,
            cache_writes: 0,
            port_reads: 0,
            port_writes: 0,
            order_writes: 0,
            delays: 0,
            tx_loads: 0,
            shifts: 0,
            synth_writes: 0,
            option_reads: 0,
            width_reads: 0,
            refresh_reads: 0,
            writes: [0; 39],
        }
    }
}

fn unexpected(addr: u32) -> ! {
    eprintln!("Unexpected FM DAC bus access at {addr:#x}");
    process::exit(1);
}

impl H8sxBus for Trial<'_> {
    fn read8(&mut self, addr: u32) -> u8 {
        if (addr as usize) < self.image.len() {
            return self.image[addr as usize];
        }
        let stack_base = STACK - STACK_SIZE as u32;
        if (stack_base..STACK).contains(&addr) {
            return self.stack[(STACK - 1 - addr) as usize];
        }
        if (MODE + LENGTH_U32..MODE + 3 * LENGTH_U32).contains(&addr) {
            if self.reads >= LENGTH_U32
                || addr != MODE + (1 + self.selected) * LENGTH_U32 + self.reads
            {
                unexpected(addr);
            }
            let val = self.vfo[self.selected as usize][self.reads as usize];
            self.reads += 1;
            return val;
        }
        if addr == SPLIT {
            return self.split;
        }
        if addr == SYNTH {
            self.refresh_reads += 1;
            return self.synth;
        }
        if addr == WAIT {
            return self.wait;
        }
        if addr == PORT {
            self.port_reads += 1;
            return self.port;
        }
        if addr == CACHE && self.option_reads != 0 {
            self.cache_reads += 1;
            return self.cache;
        }
        if addr == WIDE && self.copied == LENGTH_U32 {
            self.wide_reads += 1;
            return self.wide;
        }
        if addr == MODE + 5 && self.wide_reads != 0 {
            self.width_reads += 1;
            return self.work[5];
        }
        if addr == NARROW && self.width_reads != 0 && self.option_reads == 0 {
            self.narrow_reads += 1;
            return self.narrow;
        }
        if addr == MODE + 3 && self.width_reads != 0 {
            self.option_reads += 1;
            return self.work[3];
        }
        unexpected(addr);
    }

    fn write8(&mut self, addr: u32, value: u8) {
        let stack_base = STACK - STACK_SIZE as u32;
        if (stack_base..STACK).contains(&addr) {
            self.stack[(STACK - 1 - addr) as usize] = value;
        } else if (MODE..MODE + LENGTH_U32).contains(&addr) {
            if addr != MODE + self.copied || self.reads != self.copied + 1 {
                unexpected(addr);
            }
            self.work[self.copied as usize] = value;
            self.copied += 1;
        } else if addr == SYNTH {
            self.synth_writes += 1;
            self.synth = value;
        } else if addr == WAIT {
            self.order_writes += 1;
            self.wait = value;
        } else if addr == CACHE {
            self.cache_writes += 1;
            self.cache = value;
        } else if addr == PORT {
            if self.port_writes >= self.writes.len() as u32 || self.cache_writes != 1 {
                unexpected(addr);
            }
            let n = self.port_writes;
            // Bit order is part of the contract even for symmetric payloads.
            if ((2..14).contains(&n) && (self.wait & 8) == 0) || (n >= 14 && (self.wait & 8) != 0) {
                unexpected(addr);
            }
            self.writes[n as usize] = value;
            self.port_writes += 1;
            self.port = value;
        } else {
            unexpected(addr);
        }
    }
}

fn waveform(t: &Trial<'_>, initial: u8, value: u8) -> bool {
    // Select the bus, assert CS5, then send four address bits low first
    // and eight data bits high first. Check data setup and both clock edges.
    let mut port = (initial & !0x18) | 0x10;
    if t.writes[0] != port {
        return false;
    }
    port = (port & !7) | 5;
    if t.writes[1] != port {
        return false;
    }
    for i in 0..12u32 {
        let bit = if i < 4 {
            (3u32 >> i) & 1
        } else {
            (u32::from(value) >> (11 - i)) & 1
        };
        port = (port & !DATA) | if bit != 0 { DATA } else { 0 };
        let pulse = &t.writes[(2 + 3 * i as usize)..(5 + 3 * i as usize)];
        if pulse[0] != port || pulse[1] != (port | CLOCK) || pulse[2] != port {
            return false;
        }
    }
    t.writes[38] == (port & !7)
}

fn allowed_pc(pc: u32) -> bool {
    (ENTRY..0x2beda).contains(&pc)
        || pc == 0x2bd92 // producer and cached return
        || (0x2c0e8..0x2c104).contains(&pc) // shared write
        || (0x3a24..0x3a30).contains(&pc)
        || (0x3a52..0x3aa6).contains(&pc) // VFO
        || (0x2922e..0x29244).contains(&pc)
        || (0x2927e..0x29282).contains(&pc)
        || (0x292a8..0x292ca).contains(&pc)
        || (0x292d6..0x292da).contains(&pc)
        || (0x292e4..0x292f2).contains(&pc)
        || (0x2930c..0x2935a).contains(&pc)
        || (0x2a856..0x2a862).contains(&pc)
}

fn check(image: &[u8], flags: u32, input: u32, control: u32, mode: u32) -> bool {
    let mut t = Trial::new(image);
    // Two VFOs disagree on both options. The cache stores the scaled byte.
    let narrow = control & 1;
    let tone = (control >> 1) & 1;
    let hit = (control >> 2) & 1;
    let force = (control >> 3) & 1;
    let send = u32::from(hit == 0 || force != 0);
    let selected = (((flags >> 7) ^ (flags >> 4)) & 1) as u8;
    let value = (if tone != 0 { input * 9 / 10 } else { input }) as u8;
    let port = if (control & 16) != 0 { 0xc8u8 } else { 0u8 };
    let wait = if (control & 16) != 0 { 0xffu8 } else { 0u8 };
    let synth = ((force as u8) << 2) | ((1 - selected) << 3) | 0x81;
    t.selected = u32::from(selected);
    t.split = flags as u8;
    t.port = port;
    t.wait = wait;
    t.synth = synth;
    t.wide = (if narrow != 0 { input ^ 255 } else { input }) as u8;
    t.narrow = (if narrow != 0 { input } else { input ^ 255 }) as u8;
    t.cache = if hit != 0 { value } else { value ^ 255 };
    for bank in 0..2usize {
        for i in 0..LENGTH {
            t.vfo[bank][i] = (3 * i + bank) as u8;
        }
        let is_sel = bank == usize::from(selected);
        t.vfo[bank][0] = (if is_sel { mode } else { mode ^ 1 }) as u8;
        t.vfo[bank][3] =
            (((if is_sel { tone } else { u32::from(tone == 0) }) << 6) | (flags & 0xbf)) as u8;
        t.vfo[bank][5] = (((if is_sel {
            narrow
        } else {
            u32::from(narrow == 0)
        }) << 4)
            | (flags & 0xef)) as u8;
    }
    let mut cpu = H8sxCpu::new();
    let seed = if (control & 16) != 0 { 0xa5a5_a5a5 } else { 0 };
    for reg in &mut cpu.er[..7] {
        *reg = seed;
    }
    cpu.pc = ENTRY;
    cpu.er[7] = STACK - 4;
    h8sx::write32(&mut t, cpu.er[7], RETURN_PC);
    for _ in 0..2000 {
        if cpu.pc == RETURN_PC {
            break;
        }
        let pc = cpu.pc;
        if !allowed_pc(pc) {
            eprintln!("Unexpected FM DAC path: {pc:#x}");
            return false;
        }
        if pc == 0x3a24 {
            t.tx_loads += 1;
        }
        if pc == 0x29314 {
            t.shifts += 1;
        }
        if pc == 0x2a856 {
            t.delays += 1;
        }
        if cpu.step(&mut t) != H8sxStatus::Ok {
            eprintln!("Unexpected H8 step at {pc:#x}");
            return false;
        }
    }
    t.tx_loads == 1
        && t.synth_writes == 1
        && t.shifts == 12 * send
        && t.refresh_reads == 1 + hit
        && t.width_reads == 1
        && t.option_reads == 1
        && cpu.pc == RETURN_PC
        && cpu.er[7] == STACK
        && t.copied == LENGTH_U32
        && t.work == t.vfo[usize::from(selected)]
        && t.synth == ((synth & !8) | (selected << 3))
        && t.wide_reads == 1
        && t.narrow_reads == narrow
        && t.cache_reads == 1
        && t.cache == value
        && t.cache_writes == send
        && t.order_writes == 2 * send
        && t.wait == if send != 0 { wait & !8 } else { wait }
        && t.port_writes == 39 * send
        && t.port_reads == t.port_writes
        && t.delays == 12 * send
        && (send == 0 || waveform(&t, port, value))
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
    // All split/active choices, both options, hit/force and two seeds.
    for flags in 0..4u32 {
        for input in 0..256u32 {
            for control in 0..32u32 {
                if !check(
                    &image,
                    ((flags & 1) << 7) | ((flags & 2) << 3),
                    input,
                    control,
                    5,
                ) {
                    eprintln!("FM DAC mismatch: flags={flags} input={input} control={control}");
                    process::exit(1);
                }
                count += 1;
            }
        }
    }
    // Vary unrelated split and option bits, including non-FM mode IDs.
    for flags in 0..256u32 {
        for mode in 0..10u32 {
            for control in 0..4u32 {
                if !check(&image, flags, 173, control, mode) {
                    eprintln!("Option mismatch: flags={flags} mode={mode} control={control}");
                    process::exit(1);
                }
                count += 1;
            }
        }
    }
    println!("MAIN 01-10 0x2be8c: {count} FM deviation trials passed");
}
