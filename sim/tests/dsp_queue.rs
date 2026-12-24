// Execute MAIN 01-10's mode, 0x52 and 0x55 producers with the real queue helper.
// The Python driver supplies the digest-checked MAIN image on stdin.

use std::io::{self, Read};
use std::process;

use ft891_sim_core::h8sx::{self, H8sxBus, H8sxCpu, H8sxStatus};

const STARTUP: u32 = 0x2023e;
const PASSBAND: u32 = 0x1fecc;
const PUSH: u32 = 0x1f0ec;
const RETURN_PC: u32 = 0x60000;
const QUEUE_MODE: u32 = 0x1fe32;
const MODE_TABLE: u32 = 0x1fea6;
const SYNC: u32 = 0x1ff3c;
const CACHE: u32 = 0xff2d3b;
const CACHE_HI: u32 = CACHE + 1;
const UI: u32 = 0xff201d;
const MODE: u32 = 0xff2070;
const MENU: u32 = 0xff8d8f;
const MANUAL: u32 = 0xff2055;
const ATAS: u32 = 0xff2054;
const SPOT: u32 = 0xff2019;
const DISPLAY: u32 = 0xff2011;
const TUNER: u32 = 0xff2027;
const FLAGS: u32 = 0xff202d;
const QUEUE: u32 = 0xff2d52;
const CAPACITY: usize = 100;
const QUEUE_BYTES: usize = 2 + 3 * CAPACITY;
const STACK_TOP: u32 = 0xffc000;
const STACK_SIZE: usize = 64;
const IMAGE_SIZE: usize = 0x60000;

struct Fixture<'a> {
    image: &'a [u8],
    flags: u8,
    mode: u8,
    menu: u8,
    manual: u8,
    atas: u8,
    spot: u8,
    display: u8,
    tuner: u8,
    entry: u32,
    substitute: bool,
    bfo: u8,
    cw_bfo: u8,
    polarity: u8,
    ui: u8,
    cache: [u8; 2],
    table_reads: u32,
    index: u32,
    ui_writes: u32,
    cache_reads: [u32; 2],
    cache_writes: [u32; 2],
    mode_reads: u32,
    menu_reads: u32,
    queue: [u8; QUEUE_BYTES], // count, head, 100 triples
    stack: [u8; STACK_SIZE],
}

impl<'a> Fixture<'a> {
    fn new_zeroed(image: &'a [u8]) -> Self {
        Self {
            image,
            flags: 0,
            mode: 0,
            menu: 0,
            manual: 0,
            atas: 0,
            spot: 0,
            display: 0,
            tuner: 0,
            entry: 0,
            substitute: false,
            bfo: 0,
            cw_bfo: 0,
            polarity: 0,
            ui: 0,
            cache: [0; 2],
            table_reads: 0,
            index: 0,
            ui_writes: 0,
            cache_reads: [0; 2],
            cache_writes: [0; 2],
            mode_reads: 0,
            menu_reads: 0,
            queue: [0; QUEUE_BYTES],
            stack: [0; STACK_SIZE],
        }
    }

    fn new_poisoned(image: &'a [u8]) -> Self {
        Self {
            image,
            flags: 0xa5,
            mode: 0xa5,
            menu: 0xa5,
            manual: 0xa5,
            atas: 0xa5,
            spot: 0xa5,
            display: 0xa5,
            tuner: 0xa5,
            entry: 0xa5a5_a5a5,
            substitute: true,
            bfo: 0xa5,
            cw_bfo: 0xa5,
            polarity: 0xa5,
            ui: 0xa5,
            cache: [0xa5; 2],
            table_reads: 0xa5a5_a5a5,
            index: 0xa5a5_a5a5,
            ui_writes: 0xa5a5_a5a5,
            cache_reads: [0xa5a5_a5a5; 2],
            cache_writes: [0xa5a5_a5a5; 2],
            mode_reads: 0,
            menu_reads: 0,
            queue: [0xa5; QUEUE_BYTES],
            stack: [0xa5; STACK_SIZE],
        }
    }

    fn ram(&mut self, addr: u32) -> &mut u8 {
        if addr >= QUEUE && (addr - QUEUE) < self.queue.len() as u32 {
            return &mut self.queue[(addr - QUEUE) as usize];
        }
        let stack_base = STACK_TOP - STACK_SIZE as u32;
        if addr >= stack_base && addr < STACK_TOP {
            return &mut self.stack[(addr - stack_base) as usize];
        }
        eprintln!("unexpected MAIN queue bus access");
        process::exit(1);
    }

    fn seed_queue(&mut self, head: u32, count: u32) {
        self.queue[0] = count as u8;
        self.queue[1] = head as u8;
        // Distinct slot markers expose shifts as well as writes to the wrong slot.
        for slot in 0..CAPACITY {
            self.queue[2 + 3 * slot..2 + 3 * slot + 3].fill((0x80 + slot) as u8);
        }
    }
}

impl H8sxBus for Fixture<'_> {
    fn read8(&mut self, addr: u32) -> u8 {
        if self.entry == QUEUE_MODE && (MODE_TABLE..MODE_TABLE + 12).contains(&addr) {
            self.table_reads += 1;
            self.index = addr - MODE_TABLE;
            if self.substitute && self.index == 5 {
                return 6;
            }
        }
        if (addr as usize) < self.image.len() {
            return self.image[addr as usize];
        }
        if self.entry == QUEUE_MODE {
            match addr {
                UI => return self.ui,
                CACHE | CACHE_HI => {
                    let idx = (addr - CACHE) as usize;
                    self.cache_reads[idx] += 1;
                    return self.cache[idx];
                }
                0xff8d6c => return self.bfo,
                0xff8d6e => return self.cw_bfo,
                0xff8da2 => return self.polarity,
                // Supply a VFO/list state that permits fixed BFO selection.
                0xff2010 | 0xff2032 | 0xff8cd0 | 0xff8cd1 | 0xff8ce4 => return 0,
                _ => {}
            }
        }
        if addr == FLAGS && self.entry != QUEUE_MODE {
            return self.flags;
        }
        if self.entry == STARTUP {
            return *self.ram(addr);
        }
        match addr {
            MODE => {
                self.mode_reads += 1;
                self.mode
            }
            MENU => {
                if self.entry != PASSBAND {
                    return *self.ram(addr);
                }
                self.menu_reads += 1;
                self.menu
            }
            MANUAL => self.manual,
            ATAS => self.atas,
            SPOT => self.spot,
            DISPLAY => self.display,
            TUNER => self.tuner,
            _ => *self.ram(addr),
        }
    }

    fn write8(&mut self, addr: u32, value: u8) {
        if self.entry == QUEUE_MODE && addr == UI {
            self.ui_writes += 1;
            self.ui = value;
        } else if self.entry == QUEUE_MODE && (addr == CACHE || addr == CACHE + 1) {
            let idx = (addr - CACHE) as usize;
            self.cache_writes[idx] += 1;
            self.cache[idx] = value;
        } else {
            *self.ram(addr) = value;
        }
    }
}

fn start(f: &mut Fixture<'_>, entry: u32) -> H8sxCpu {
    let mut cpu = H8sxCpu::new();
    // Do not let zeroed registers supply the expected high argument byte.
    for reg in &mut cpu.er[..7] {
        *reg = 0xa5a5_a5a5;
    }
    cpu.pc = entry;
    cpu.er[7] = STACK_TOP - 4;
    h8sx::write32(f, cpu.er[7], RETURN_PC);
    cpu
}

fn trial(
    image: &[u8],
    entry: u32,
    flags: u32,
    head: u32,
    count: u32,
    mode: u32,
    menu: u32,
    controls: u32,
) -> bool {
    let mut f = Fixture::new_poisoned(image);
    let mut pushes = 0u32;
    let mut mode_calls = 0u32;
    let mut dispatches = 0u32;
    let mut effective = mode & 15;
    let mut enabled = (flags >> 5) & 1;
    let mut opcode = 0x52u8;
    let mut value = 0x32u8;
    let mut mode_reads = 0u32;
    let mut menu_reads = 0u32;

    f.flags = flags as u8;
    f.entry = entry;
    if entry == PASSBAND {
        f.mode = mode as u8;
        f.menu = menu as u8;
        // Set unrelated bits too. The five controls are independent inputs.
        f.manual = if (controls & 1) != 0 { 0xff } else { 0x7f };
        f.atas = if (controls & 2) != 0 { 0xff } else { 0xef };
        f.spot = if (controls & 4) != 0 { 0xff } else { 0xfd };
        f.display = if (controls & 8) != 0 { 0xff } else { 0xbf };
        f.tuner = if (controls & 16) != 0 { 0xff } else { 0x7f };
        if (controls & 7) != 0 || ((controls & 24) == 24 && effective != 3) {
            effective = 2;
        }
        mode_reads = u32::from((flags & 0x90) != 0);
        menu_reads = u32::from(mode_reads != 0 && effective < 2);
        enabled = u32::from(mode_reads != 0 && effective < 10 && effective != 5);
        opcode = 0x55;
        value = if effective < 2 {
            (menu & 7) as u8
        } else if effective == 4 {
            2
        } else {
            3
        };
    }
    f.seed_queue(head, count);
    let mut expected = f.queue;
    if enabled != 0 {
        let cap = CAPACITY as u32;
        let tail = ((head + count) % cap) as usize;
        expected[0] = (if count < cap { count + 1 } else { cap }) as u8;
        expected[1] = ((head + u32::from(count == cap)) % cap) as u8;
        expected[2 + tail * 3] = opcode;
        expected[3 + tail * 3] = value;
        expected[4 + tail * 3] = 0;
    }

    let mut cpu = start(&mut f, entry);
    for _ in 0..256 {
        if cpu.pc == RETURN_PC {
            break;
        }
        let push = (PUSH..0x1f158).contains(&cpu.pc);
        if entry == STARTUP {
            if !push && !(STARTUP..0x20254).contains(&cpu.pc) {
                return false;
            }
        } else if !push
            && !(PASSBAND..0x1ff3c).contains(&cpu.pc)
            && !(0x26952..0x26996).contains(&cpu.pc) // mode helpers
            && !(0x2a6aa..0x2a6c8).contains(&cpu.pc)
        // switch
        {
            return false;
        }
        if cpu.pc == 0x2695c {
            if (cpu.er[0] & 255) != (mode & 15) {
                return false;
            }
            mode_calls += 1;
        }
        if cpu.pc == 0x2a6aa {
            if (cpu.er[0] & 255) != effective {
                return false;
            }
            dispatches += 1;
        }
        if cpu.pc == PUSH {
            pushes += 1;
        }
        if cpu.step(&mut f) != H8sxStatus::Ok {
            return false;
        }
    }
    cpu.pc == RETURN_PC
        && cpu.er[7] == STACK_TOP
        && pushes == enabled
        && mode_calls == mode_reads
        && dispatches == mode_reads
        && f.mode_reads == mode_reads
        && f.menu_reads == menu_reads
        && expected == f.queue
}

fn sideband(id: u32, settings: u32) -> u32 {
    match id {
        0 | 1 => {
            if (settings & 1) != 0 {
                0
            } else {
                1
            }
        }
        2 | 3 => {
            if (settings & 2) != 0 {
                3
            } else {
                2
            }
        }
        6 | 7 => {
            if (settings & 4) != 0 {
                6
            } else {
                7
            }
        }
        8 | 9 => {
            if (settings & 8) != 0 {
                8
            } else {
                9
            }
        }
        _ => id,
    }
}

#[allow(clippy::too_many_arguments)]
fn mode_trial(
    image: &[u8],
    mode: u32,
    tx: u32,
    controls: u32,
    settings: u32,
    flags: u32,
    hit: u32,
    full: u32,
    substitute: bool,
) -> bool {
    let mut f = Fixture::new_zeroed(image);
    let mut effective = mode;
    let mut pushes = 0u32;
    let mut mode_calls = 0u32;
    let mut bfo_calls = 0u32;
    let mut swaps = 0u32;
    let mut syncs = 0u32;
    if (controls & 7) != 0 || (tx != 0 && (controls & 8) != 0 && mode != 3) {
        effective = 2;
    }
    let bfo = sideband(effective, settings);
    let mut index = bfo;
    if (settings & 16) != 0 && (index == 6 || index == 7) {
        index ^= 1;
    }
    // Controls change only the FM table read, not the file.
    let code = if substitute {
        6u8
    } else {
        image[(MODE_TABLE + index) as usize]
    };
    let old = if hit != 0 {
        code
    } else if substitute {
        5
    } else {
        0xff
    };
    let send = u32::from(old != code || (tx == 0 && (flags & 0xc0) != 0));
    let tx_idx = tx as usize;
    let other_idx = 1 - tx_idx;

    // controls: manual, ATAS, spot and tuner override, respectively.
    f.entry = QUEUE_MODE;
    f.mode = (0xf0 | mode) as u8;
    f.display = (tx << 6) as u8;
    f.manual = ((controls & 1) << 7) as u8;
    f.atas = ((controls & 2) << 3) as u8;
    f.spot = ((controls & 4) >> 1) as u8;
    f.tuner = ((controls & 8) << 4) as u8;
    // settings: SSB, CW, RTTY and DATA sideband, then both polarities.
    f.bfo = (settings & 0x0d) as u8;
    f.cw_bfo = ((settings >> 1) & 1) as u8;
    f.polarity = (((settings & 16) >> 1) | ((settings & 32) >> 3)) as u8;
    f.ui = flags as u8;
    f.substitute = substitute;
    f.cache[tx_idx] = old;
    f.cache[other_idx] = if hit != 0 { 0xff } else { code };
    f.seed_queue(99, if full != 0 { CAPACITY as u32 } else { 0 });
    let mut expected = f.queue;
    if send != 0 {
        // Slots 99, 0 and 1. A full queue drops three entries.
        expected[0] = if full != 0 { CAPACITY as u8 } else { 3 };
        expected[1] = if full != 0 { 2 } else { 99 };
        let commands: [u8; 9] = [
            if tx != 0 { 0x51 } else { 0x31 },
            code,
            0,
            0x3a,
            0,
            0,
            0x39,
            1,
            0,
        ];
        expected[2 + 3 * 99..2 + 3 * 99 + 3].copy_from_slice(&commands[..3]);
        expected[2..8].copy_from_slice(&commands[3..9]);
    }
    let mut cpu = start(&mut f, QUEUE_MODE);
    for _ in 0..512 {
        if cpu.pc == RETURN_PC {
            break;
        }
        let pc = cpu.pc;
        if !(PUSH..0x1f158).contains(&pc)
            && !(QUEUE_MODE..MODE_TABLE).contains(&pc)
            && !(0x1feb2..PASSBAND).contains(&pc)
            && !(SYNC..0x1ff52).contains(&pc)
            && !(0x26952..0x26b18).contains(&pc) // mode and BFO helpers
            && !(0x3b9e..0x3bea).contains(&pc) // plain VFO check and shared exit
            && pc != 0x3d4a
            && pc != 0x3d4c
        {
            return false;
        }
        if pc == 0x2695c {
            if (cpu.er[0] & 255) != mode {
                return false;
            }
            mode_calls += 1;
        }
        if pc == 0x269d6 {
            if (cpu.er[0] & 255) != effective {
                return false;
            }
            bfo_calls += 1;
        }
        if pc == 0x1feb2 {
            if (cpu.er[0] & 255) != bfo {
                return false;
            }
            swaps += 1;
        }
        if pc == PUSH {
            if f.cache[tx_idx] != code || f.cache_writes[tx_idx] != 1 {
                return false;
            }
            pushes += 1;
        }
        if pc == SYNC {
            if pushes != 1 || f.ui_writes != 1 || (f.ui & 0x40) != 0 {
                return false;
            }
            syncs += 1;
        }
        if cpu.step(&mut f) != H8sxStatus::Ok {
            return false;
        }
    }
    let expected_ui = if send != 0 {
        (flags as u8) & !0x40
    } else {
        flags as u8
    };
    cpu.pc == RETURN_PC
        && cpu.er[7] == STACK_TOP
        && mode_calls == 1
        && bfo_calls == 1
        && swaps == 1
        && f.mode_reads == 1
        && f.table_reads == 1
        && f.index == index
        && pushes == 3 * send
        && syncs == send
        && f.cache_reads[tx_idx] == u32::from(tx != 0 || (flags & 0xc0) == 0)
        && f.cache_reads[other_idx] == 0
        && f.cache_writes[tx_idx] == send
        && f.cache_writes[other_idx] == 0
        && f.cache[tx_idx] == code
        && f.cache[other_idx] == if hit != 0 { 0xff } else { code }
        && f.ui_writes == send
        && f.ui == expected_ui
        && expected == f.queue
}

fn check_modes(image: &[u8]) -> bool {
    let mut trials = 0u32;
    let table_start = MODE_TABLE as usize;
    if image[table_start + 4] != 5
        || image[table_start + 5] != 5
        || image[table_start..table_start + 12].contains(&6)
    {
        eprintln!("Unexpected MAIN mode table for AM/FM");
        return false;
    }
    for mode in 0..10u32 {
        for mask in 0..8u32 {
            let tx = mask & 1;
            let hit = (mask >> 1) & 1;
            let full = mask >> 2;
            // Cross all fixed BFO, polarity and TX override combinations.
            for i in 0..1024u32 {
                if !mode_trial(image, mode, tx, i >> 6, i & 63, 0, hit, full, false) {
                    eprintln!("Mode selection mismatch: mode={mode} mask={mask} inputs={i}");
                    return false;
                }
                trials += 1;
            }
            for flags in 0..256u32 {
                if !mode_trial(image, mode, tx, 0, 0, flags, hit, full, false) {
                    eprintln!("Mode cache mismatch: mode={mode} mask={mask} flags={flags}");
                    return false;
                }
                trials += 1;
            }
        }
    }
    for tx in 0..2u32 {
        if !mode_trial(image, 5, tx, 0, 0, 0, 0, 0, true) {
            eprintln!("FM table control mismatch: tx={tx}");
            return false;
        }
    }
    println!("MAIN 01-10 0x1fe32: {trials} mode combinations and two FM table controls passed");
    true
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
    if !check_modes(&image) {
        process::exit(1);
    }
    let mut trials = 0u32;
    for flags in 0..256u32 {
        for head in 0..CAPACITY as u32 {
            for count in 0..=CAPACITY as u32 {
                if !trial(&image, STARTUP, flags, head, count, 0, 0, 0) {
                    eprintln!("MAIN queue mismatch: flags={flags} head={head} count={count}");
                    process::exit(1);
                }
                trials += 1;
            }
        }
    }
    println!("MAIN 01-10 0x2023e: {trials} flag and DSP queue combinations passed");
    trials = 0;
    // All flag/mode bytes. Start at slot 99 with the next push wrapping.
    for mode in 0..256u32 {
        for flags in 0..256u32 {
            if !trial(&image, PASSBAND, flags, 99, 1, mode, 0xfe, 0) {
                eprintln!("TX passband gate mismatch: flags={flags} mode={mode}");
                process::exit(1);
            }
            trials += 1;
        }
    }
    // All menu bytes and override combinations, with empty and full queues.
    for mode in 0..16u32 {
        for controls in 0..32u32 {
            for menu in 0..256u32 {
                for count in [0u32, CAPACITY as u32] {
                    if !trial(
                        &image,
                        PASSBAND,
                        0x90,
                        99,
                        count,
                        0xf0 | mode,
                        menu,
                        controls,
                    ) {
                        eprintln!(
                            "TX passband mismatch: mode={mode} controls={controls} menu={menu} count={count}"
                        );
                        process::exit(1);
                    }
                    trials += 1;
                }
            }
        }
    }
    println!("MAIN 01-10 0x1fecc: {trials} TX passband combinations passed");
}
