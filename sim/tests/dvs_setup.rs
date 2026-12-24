// MAIN 01-10: check the conditional DVS command during DSP link setup.
// The driver verifies the MAIN digest before starting the isolated H8SX.

use std::io::{self, Read};
use std::process;

use ft891_sim_core::h8sx::{self, H8sxBus, H8sxCpu, H8sxStatus};

const PUSH: u32 = 0x1f0ec;
const INIT: u32 = 0x1f158;
const ENABLE: u32 = 0x1f1fe;
const SCI: u32 = 0x1f214;
const DEFAULTS: u32 = 0x1f1f6;
const COPY: u32 = 0x2a7d6;
const DELAY: u32 = 0x2a844;
const START: u32 = 0x20254;
const PLAY: u32 = 0x20268;
const PREPARE: u32 = 0x2026e;
const ALL: u32 = 0x20274;
const STOP: u32 = 0x2027a;
const END: u32 = 0x60000;
const TOP: u32 = 0xffc000;
const UI: u32 = 0xff201d;
const LINK: u32 = 0xff202c;
const CHANNEL: u32 = 0xff242f;
const CACHE: u32 = 0xff2d3b;
const QUEUE: u32 = 0xff2d52;
const CAPACITY: usize = 100;
const QUEUE_BYTES: usize = 2 + 3 * CAPACITY;
const AFTER: u32 = QUEUE + QUEUE_BYTES as u32;
const SMR: u32 = 0xffff60;
const SCR: u32 = 0xffff62;
const STACK_SIZE: usize = 64;
const IMAGE_SIZE: usize = END as usize;

struct Fixture<'a> {
    image: &'a [u8],
    stack: [u8; STACK_SIZE],
    queue: [u8; QUEUE_BYTES],
    sci: [u8; 7],
    link: u8,
    channel: u8,
    ui: u8,
    writes: u32,
    pushes: u32,
    all_calls: u32,
    channel_reads: u32,
    consumed: u32,
    widths: u32,
    delays: u32,
    copy_iterations: u32,
    enable_calls: u32,
    sci_calls: u32,
    substitute: bool,
    trace: [(u32, u8); 48],
}

impl<'a> Fixture<'a> {
    fn new(image: &'a [u8], channel: u8, link: u8, ui: u8) -> Self {
        Self {
            image,
            stack: [0; STACK_SIZE],
            queue: [0; QUEUE_BYTES],
            sci: [0; 7],
            link,
            channel,
            ui,
            writes: 0,
            pushes: 0,
            all_calls: 0,
            channel_reads: 0,
            consumed: 0,
            widths: 0,
            delays: 0,
            copy_iterations: 0,
            enable_calls: 0,
            sci_calls: 0,
            substitute: false,
            trace: [(0, 0); 48],
        }
    }

    fn storage(&mut self, addr: u32) -> &mut u8 {
        if (QUEUE..AFTER).contains(&addr) {
            return &mut self.queue[(addr - QUEUE) as usize];
        }
        let stack_base = TOP - STACK_SIZE as u32;
        if (stack_base..TOP).contains(&addr) {
            return &mut self.stack[(addr - stack_base) as usize];
        }
        if addr == UI {
            return &mut self.ui;
        }
        if addr == LINK {
            return &mut self.link;
        }
        if (SMR..SMR + 7).contains(&addr) {
            return &mut self.sci[(addr - SMR) as usize];
        }
        eprintln!("unexpected DVS setup access {addr:x}");
        process::exit(1);
    }
}

impl H8sxBus for Fixture<'_> {
    fn read8(&mut self, addr: u32) -> u8 {
        if addr < END {
            if (DEFAULTS..ENABLE).contains(&addr) {
                if addr != DEFAULTS + self.widths {
                    process::exit(1);
                }
                self.widths += 1;
                if self.substitute {
                    return (0x40 + addr - DEFAULTS) as u8;
                }
            }
            return self.image[addr as usize];
        }
        if addr == CHANNEL {
            self.channel_reads += 1;
            return self.channel;
        }
        // The link test follows the first push. A second push must see the
        // request bit already consumed.
        if addr == LINK && self.pushes != 1 {
            process::exit(1);
        }
        *self.storage(addr)
    }

    fn write8(&mut self, addr: u32, value: u8) {
        let stack_base = TOP - STACK_SIZE as u32;
        if !(stack_base..TOP).contains(&addr) && !(QUEUE..AFTER).contains(&addr) {
            if self.writes >= 48 {
                process::exit(1);
            }
            self.trace[self.writes as usize] = (addr, value);
            self.writes += 1;
        }
        if addr == LINK {
            if self.pushes != 1 || self.all_calls != 0 {
                process::exit(1);
            }
            self.consumed += 1;
        }
        // Cache writes are checked in order, not read back by these routines.
        if (CACHE..QUEUE).contains(&addr) || (0xff2e89..=0xff2e98).contains(&addr) {
            return;
        }
        *self.storage(addr) = value;
    }
}

fn run(f: &mut Fixture<'_>, entry: u32, seed: u32) -> bool {
    let mut cpu = H8sxCpu::new();
    for reg in &mut cpu.er[..7] {
        *reg = seed;
    }
    cpu.pc = entry;
    cpu.er[7] = TOP - 4;
    h8sx::write32(f, TOP - 4, END);
    for _ in 0..1600 {
        if cpu.pc == END {
            break;
        }
        let pc = cpu.pc;
        let in_init = entry == INIT
            && ((INIT..DEFAULTS).contains(&pc)
                || (ENABLE..0x1f252).contains(&pc)
                || (0x2a7c0..0x2a7c4).contains(&pc)
                || (COPY..0x2a7e2).contains(&pc)
                || (DELAY..0x2a856).contains(&pc));
        if !(PUSH..0x1f156).contains(&pc) && !(START..0x20280).contains(&pc) && !in_init {
            return false;
        }
        f.enable_calls += u32::from(pc == ENABLE);
        f.sci_calls += u32::from(pc == SCI);
        f.delays += u32::from(pc == DELAY);
        f.copy_iterations += u32::from(pc == COPY);
        if pc == PUSH && entry == INIT && f.pushes == 0 && f.writes != 33 {
            return false;
        }
        f.pushes += u32::from(pc == PUSH);
        if pc == ALL {
            if entry == INIT && (f.consumed == 0 || (f.link & 1) != 0) {
                return false;
            }
            f.all_calls += 1;
        }
        if cpu.step(f) != H8sxStatus::Ok {
            return false;
        }
    }
    cpu.pc == END && cpu.er[7] == TOP
}

fn setup_writes(f: &Fixture<'_>, ui: u8, link: u8) -> bool {
    const IO: [u32; 8] = [2, 0, 1, 2, 4, 6, 2, 2];
    const VALUES: [u8; 8] = [0, 0, 0x11, 0x20, 0, 0xf2, 0x30, 0x70];
    const CACHE_OFFSETS: [u32; 25] = [
        0x2d4a, 0x2d4b, 0x2d4c, 0x2d4d, 0x2d4e, 0x2d4f, 0x2d50, 0x2d3b, 0x2d3c, 0x2d3f, 0x2d48,
        0x2d44, 0x2d41, 0x2e89, 0x2e8a, 0x2e8b, 0x2e8c, 0x2e94, 0x2e95, 0x2e8e, 0x2e90, 0x201d,
        0x2e96, 0x2e97, 0x2e98,
    ];
    if f.writes != 33 + u32::from(link & 1)
        || f.widths != 7
        || f.copy_iterations != 7
        || f.enable_calls != 1
        || f.sci_calls != 1
        || f.delays != 3
        || f.sci[(SCR - SMR) as usize] != 0x70
    {
        return false;
    }
    for i in 0..8 {
        if f.trace[i] != (SMR + IO[i], VALUES[i]) {
            return false;
        }
    }
    for (i, &offset) in CACHE_OFFSETS.iter().enumerate() {
        let addr = 0xff0000 + offset;
        let mut value = if addr == UI {
            ui | 0x40
        } else if addr == 0xff2d44 {
            0xfe
        } else {
            0xff
        };
        if f.substitute && i < 7 {
            value = (0x40 + i) as u8;
        }
        if f.trace[8 + i] != (addr, value) {
            return false;
        }
    }
    (link & 1) == 0 || f.trace[33] == (LINK, link & !1)
}

fn append(queue: &mut [u8; QUEUE_BYTES], opcode: u8, word: u32) {
    let tail = 2 + 3 * ((usize::from(queue[0]) + usize::from(queue[1])) % CAPACITY);
    queue[tail] = opcode;
    queue[tail + 1] = word as u8;
    queue[tail + 2] = (word >> 8) as u8;
    if usize::from(queue[0]) == CAPACITY {
        queue[1] = ((usize::from(queue[1]) + 1) % CAPACITY) as u8;
    } else {
        queue[0] += 1;
    }
}

fn trial(image: &[u8], entry: u32, byte: u32, seed: u32, head: u32, count: u32) -> bool {
    let link_init = if entry == INIT {
        byte as u8
    } else {
        (byte as u8) ^ 0xff
    };
    let mut f = Fixture::new(image, byte as u8, link_init, seed as u8);
    f.queue[0] = count as u8;
    f.queue[1] = head as u8;
    for i in 0..CAPACITY {
        f.queue[2 + 3 * i..2 + 3 * i + 3].fill((0x80 + i) as u8);
    }
    let mut expected = f.queue;
    if entry == INIT {
        for i in 0..2u32 {
            let link = f.link;
            let ui = f.ui;
            let gate = u32::from(link & 1);
            f.writes = 0;
            f.pushes = 0;
            f.all_calls = 0;
            f.consumed = 0;
            f.widths = 0;
            f.delays = 0;
            f.copy_iterations = 0;
            f.enable_calls = 0;
            f.sci_calls = 0;
            // Second setup uses the surviving link flags and queue. On one
            // seed only, distinguish copied defaults from literal 0xff.
            f.substitute = i == 1 && seed != 0;
            append(&mut expected, 0xf0, 0);
            if gate != 0 {
                append(&mut expected, 0x47, 0x3f00);
            }
            if !run(&mut f, INIT, seed)
                || f.channel_reads != 0
                || f.pushes != 1 + gate
                || f.all_calls != gate
                || f.consumed != gate
                || f.link != (link & !1)
                || !setup_writes(&f, ui, link)
                || f.queue != expected
            {
                return false;
            }
        }
        return true;
    }
    let mut word = byte << 8;
    match entry {
        START => word |= 0x1000,
        PLAY => word |= 0x2064,
        PREPARE => word |= 0x3000,
        ALL => word = 0x3f00,
        STOP => {}
        _ => return false,
    }
    append(&mut expected, 0x47, word);
    run(&mut f, entry, seed)
        && f.pushes == 1
        && f.channel_reads == u32::from(entry != ALL)
        && f.writes == 0
        && f.queue == expected
}

fn main() {
    const ENTRIES: [u32; 6] = [INIT, START, PLAY, PREPARE, ALL, STOP];
    const COUNTS: [u32; 4] = [0, 98, 99, 100];
    let mut image = Vec::with_capacity(IMAGE_SIZE + 1);
    if io::stdin()
        .take((IMAGE_SIZE + 1) as u64)
        .read_to_end(&mut image)
        .is_err()
        || image.len() != IMAGE_SIZE
    {
        process::exit(1);
    }
    let mut trials = 0u32;
    for &entry in &ENTRIES {
        for n in 0..2u32 {
            let seed = if n != 0 { 0xa5a5_a5a5 } else { 0 };
            for k in 0..2u32 {
                let head = if k != 0 { 99 } else { 0 };
                for &count in &COUNTS {
                    for b in 0..256u32 {
                        if !trial(&image, entry, b, seed, head, count) {
                            eprintln!(
                                "DVS setup: entry {entry:x} seed {n} head {head} count {count} byte {b}"
                            );
                            process::exit(1);
                        }
                        trials += 1;
                    }
                }
            }
        }
    }
    println!("MAIN 01-10 DVS setup: {trials} trials passed");
}
