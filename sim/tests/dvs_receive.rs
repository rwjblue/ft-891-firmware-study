// MAIN 01-10: deliver synthetic DSP notifications through the stock RXI2 vector.
// The driver verifies the MAIN digest. No SCI timing or DSP mock.

use std::io::{self, Read};
use std::process;

use ft891_sim_core::h8sx::{H8sxBus, H8sxCpu, H8sxStatus};

const END: u32 = 0x60000;
const TOP: u32 = 0xffc000;
const RX: u32 = 0x2031e;
const DISPATCH: u32 = 0x203de;
const HANDLER: u32 = 0x2046c;
const DVS: u32 = 0xff2041;
const LINK: u32 = 0xff202c;
const CHANNEL: u32 = 0xff242f;
const EXPECT: u32 = 0xff2d43;
const TIMER: u32 = 0xff2e82;
const FIRST: u32 = 0xff2e83;
const SECOND: u32 = 0xff2e84;
const SSR: u32 = 0xffff64;
const RDR: u32 = 0xffff65;
const SYNTH: u32 = 0xff2012;
const BOOT: u32 = 0xff200e;
const MAJOR: u32 = 0xff2004;
const MINOR: u32 = 0xff2005;
const A2: u32 = 0xff2d46;
const A2_HI: u32 = A2 + 1;
const METER: u32 = 0xff2d49;
const STACK_SIZE: usize = 64;
const IMAGE_SIZE: usize = END as usize;

struct Fixture<'a> {
    image: &'a [u8],
    stack: [u8; STACK_SIZE],
    data: u8,
    status: u8,
    link: u8,
    expect: u8,
    timer: u8,
    first: u8,
    second: u8,
    flags: u8,
    channel: u8,
    synth: u8,
    major: u8,
    minor: u8,
    a2: [u8; 2],
    meter: u8,
    writes: u32,
    dispatch: u32,
    handler: u32,
    store_a2: u32,
    rdr_reads: u32,
    ssr_reads: u32,
    trace: [(u32, u8); 16],
}

impl<'a> Fixture<'a> {
    fn new(image: &'a [u8], link: u8, flags: u8, channel: u8, expect: u8) -> Self {
        Self {
            image,
            stack: [0; STACK_SIZE],
            data: 0,
            status: 0,
            link,
            expect,
            timer: 0,
            first: 0,
            second: 0,
            flags,
            channel,
            synth: 0,
            major: 0,
            minor: 0,
            a2: [0; 2],
            meter: 0,
            writes: 0,
            dispatch: 0,
            handler: 0,
            store_a2: 0,
            rdr_reads: 0,
            ssr_reads: 0,
            trace: [(0, 0); 16],
        }
    }

    fn storage(&mut self, addr: u32) -> &mut u8 {
        let stack_base = TOP - STACK_SIZE as u32;
        if (stack_base..TOP).contains(&addr) {
            return &mut self.stack[(addr - stack_base) as usize];
        }
        match addr {
            SSR => &mut self.status,
            LINK => &mut self.link,
            EXPECT => &mut self.expect,
            TIMER => &mut self.timer,
            FIRST => &mut self.first,
            SECOND => &mut self.second,
            DVS => &mut self.flags,
            SYNTH => &mut self.synth,
            MAJOR => &mut self.major,
            MINOR => &mut self.minor,
            A2 | A2_HI => &mut self.a2[(addr - A2) as usize],
            METER => &mut self.meter,
            _ => {
                eprintln!("unexpected RXI2 address {addr:x}");
                process::exit(1);
            }
        }
    }

    fn matches(&self, i: u32, addr: u32, value: u8) -> bool {
        i < self.writes && self.trace[i as usize] == (addr, value)
    }
}

impl H8sxBus for Fixture<'_> {
    fn read8(&mut self, addr: u32) -> u8 {
        if addr < END {
            return self.image[addr as usize];
        }
        if addr == CHANNEL {
            return self.channel;
        }
        if addr == BOOT {
            return 0; // not ready for RX level updates
        }
        if addr == RDR {
            self.rdr_reads += 1;
            return self.data;
        }
        if addr == SSR {
            if self.rdr_reads != 1 {
                process::exit(1);
            }
            self.ssr_reads += 1;
        }
        *self.storage(addr)
    }

    fn write8(&mut self, addr: u32, value: u8) {
        let stack_base = TOP - STACK_SIZE as u32;
        if !(stack_base..TOP).contains(&addr) {
            if self.writes >= 16 {
                process::exit(1);
            }
            self.trace[self.writes as usize] = (addr, value);
            self.writes += 1;
        }
        *self.storage(addr) = value;
    }
}

fn receive(cpu: &mut H8sxCpu, f: &mut Fixture<'_>, b: u8) -> bool {
    let before = cpu.er;
    f.data = b;
    f.status = 0xff;
    f.rdr_reads = 0;
    f.ssr_reads = 0;
    f.writes = 0;
    // Inject one byte per interrupt, using the image vector and stock RTE.
    if !cpu.irq(f, 153, 4) || cpu.pc != RX {
        return false;
    }
    for _ in 0..192 {
        if cpu.pc == END {
            break;
        }
        let pc = cpu.pc;
        if !(RX..0x204ea).contains(&pc) && !(0x1f358..0x1f360).contains(&pc) {
            return false;
        }
        f.store_a2 += u32::from(pc == 0x1f358);
        f.dispatch += u32::from(pc == DISPATCH);
        f.handler += u32::from(pc == HANDLER);
        if cpu.step(f) != H8sxStatus::Ok {
            return false;
        }
    }
    cpu.pc == END
        && cpu.ccr == 1
        && before == cpu.er
        && f.rdr_reads == 1
        && f.ssr_reads == 1
        && f.status == 0xbf
}

fn start(seed: u32) -> H8sxCpu {
    let mut cpu = H8sxCpu::new();
    cpu.pc = END;
    cpu.er[7] = TOP;
    cpu.ccr = 1;
    for reg in &mut cpu.er[..7] {
        *reg = seed;
    }
    cpu
}

// Only the highest priority enabled family gets a comparison. Check both
// writes on a 0x30 match and count even stores that leave flags unchanged.
fn check_status(f: &Fixture<'_>, pos: &mut u32, mut flags: u8, channel: u8, status: u8) -> bool {
    let mut set = 0u8;
    if status == 0x3f {
        return f.flags == flags;
    }
    if (flags & 0x10) != 0 {
        if status == (channel | 0x30) {
            flags &= !0x10;
            let idx = *pos;
            *pos += 1;
            if !f.matches(idx, DVS, flags) {
                return false;
            }
            set = 8;
        }
    } else if (flags & 0x40) != 0 {
        if status == (channel | 0x10) {
            set = 4;
        }
    } else if (flags & 0x20) != 0 {
        if status == (channel | 0x40) {
            set = 2;
        } else if status == (channel | 0x20) {
            set = 1;
        }
    }
    flags |= set;
    if set != 0 {
        let idx = *pos;
        *pos += 1;
        if !f.matches(idx, DVS, flags) {
            return false;
        }
    }
    f.flags == flags
}

fn trial(
    image: &[u8],
    flags: u8,
    channel: u8,
    prefix: u8,
    status: u8,
    mode: u8,
    seed: u32,
) -> bool {
    let mut f = Fixture::new(image, 0xa0, flags, channel, mode);
    let mut cpu = start(seed);
    if !receive(&mut cpu, &mut f, prefix)
        || f.handler != 0
        || f.dispatch != 0
        || f.flags != flags
        || f.writes != 4
        || !f.matches(0, SSR, 0xbf)
        || !f.matches(1, FIRST, prefix)
        || !f.matches(2, LINK, 0xb0)
        || !f.matches(3, TIMER, 5)
        || f.expect != mode
    {
        return false;
    }
    if !receive(&mut cpu, &mut f, status)
        || f.dispatch != 1
        || !f.matches(0, SSR, 0xbf)
        || !f.matches(1, SECOND, status)
        || !f.matches(2, LINK, 0xa0)
    {
        return false;
    }

    let mut pos = 3u32;
    let mut handler = false;
    match mode {
        1 => {} // boot bit 3 supplied clear
        3 => {
            if !f.matches(pos, A2, status) || !f.matches(pos + 1, A2 + 1, prefix) {
                return false;
            }
            pos += 2;
        }
        5 => {
            if !f.matches(pos, METER, prefix) {
                return false;
            }
            pos += 1;
        }
        6 => {
            if !f.matches(pos, LINK, 0xa0)
                || !f.matches(pos + 1, SYNTH, 0x20)
                || !f.matches(pos + 2, MINOR, prefix)
                || !f.matches(pos + 3, MAJOR, status)
            {
                return false;
            }
            pos += 4;
        }
        _ => {
            handler = prefix == 0xc7;
            if handler && !check_status(&f, &mut pos, flags, channel, status) {
                return false;
            }
        }
    }
    f.handler == u32::from(handler)
        && f.store_a2 == u32::from(mode == 3)
        && (handler || f.flags == flags)
        && f.timer == 5
        && f.matches(pos, EXPECT, 0)
        && f.matches(pos + 1, LINK, 0xa0)
        && f.matches(pos + 2, LINK, 0x80)
        && pos + 3 == f.writes
}

// With bit 3 set the single-byte ACK can precede, interrupt, or follow
// a notification. Do not reset RAM between interrupts.
fn ack_trial(image: &[u8], after: usize, seed: u32) -> bool {
    const ON_ACK: [u8; 3] = [0xa0, 0xb0, 0x80];
    let mut f = Fixture::new(image, 0xa8, 0xa0, 2, 0);
    let mut cpu = start(seed);
    if after != 0 && (!receive(&mut cpu, &mut f, 0xc7) || f.link != 0xb8 || f.dispatch != 0) {
        return false;
    }
    if after == 2 && (!receive(&mut cpu, &mut f, 0x22) || f.link != 0x88 || f.flags != 0xa1) {
        return false;
    }
    if !receive(&mut cpu, &mut f, 6)
        || f.link != 0x80
        || f.writes != 5
        || !f.matches(0, SSR, 0xbf)
        || !f.matches(1, LINK, ON_ACK[after])
        || !f.matches(2, EXPECT, 0)
        || !f.matches(3, LINK, if after == 2 { 0x80 } else { 0xa0 })
        || !f.matches(4, LINK, 0x80)
    {
        return false;
    }
    if after == 0 && !receive(&mut cpu, &mut f, 0xc7) {
        return false;
    }
    if after < 2 && !receive(&mut cpu, &mut f, 0x22) {
        return false;
    }
    if after == 1 {
        return f.dispatch == 0
            && f.handler == 0
            && f.flags == 0xa0
            && f.first == 0x22
            && f.link == 0x90;
    }
    f.dispatch == 1 && f.handler == 1 && f.flags == 0xa1 && f.link == 0x80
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
    let mut pairs = 0u32;
    let mut controls = 0u32;
    for i in 0..2u32 {
        let seed = if i != 0 { 0xa5a5_a5a5 } else { 0 };
        for ch in 0..6u8 {
            let channel = if ch == 5 { 15 } else { ch }; // include the 0x3f exception
            for s in 0..=255u8 {
                for flags in 0..=255u8 {
                    if !trial(&image, flags, channel, 0xc7, s, 0, seed) {
                        eprintln!(
                            "RXI2: seed {i} channel {channel} status {s:02x} flags {flags:02x}"
                        );
                        process::exit(1);
                    }
                    pairs += 1;
                }
            }
        }
        for x in 0..=255u8 {
            if !trial(&image, 0xa0, 2, x, 0x22, 0, seed)
                || !trial(&image, 0xa0, 2, 0xc7, 0x22, x, seed)
            {
                eprintln!("RXI2 prefix or mode: seed {i} byte {x:02x}");
                process::exit(1);
            }
            controls += 2;
        }
        for n in 0..3usize {
            if !ack_trial(&image, n, seed) {
                eprintln!("RXI2 ACK: seed {i} after {n} bytes");
                process::exit(1);
            }
            controls += 1;
        }
    }
    println!("MAIN 01-10 RXI2: {pairs} DVS pairs and {controls} controls passed");
}
