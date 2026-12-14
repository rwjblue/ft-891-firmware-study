// DSP 02-05 synthetic caller state through the second command entry and PLLC0 setup.
import { words } from "./words.ts";

const STORE = 0x80000000, SP = 0x11835d20, MAIN = 0x11815000;
const PLL = 0x11814258, SPI = 0x1181306c, COMMAND = 0x1180eb20;
const PLL_ARGS = [1, 39, 0, 1, 0, 4, 5];
// Four-byte calls from McASP0 setup through TX baseband init.
const INITIALIZERS = [
  0x1180f810, 0x11812d68, 0x11814e84, SPI, 0x11817200, 0x11812a0c, 0x1180c100,
  0x118119a0, 0x1180ef84, 0x11804800, 0x11813440, 0x11803a0c, 0x11808194,
  0x1180b694, 0x11808ba0, 0x1181190c, 0x1180e520, 0x1180ca2c, 0x11807240,
  0x11811588, 0x11810cf8, 0x1180d800, 0x1180e500, 0x1180a044, 0x11811e6c,
  0x1180f9c0, 0x11808a34, 0x1180af44, 0x1180b840,
];

type Control = [csr: number, tsr: number, ier: number, istp: number, icr: number, ifr: number];

function pllSetup(link: number, control: Control): number[] {
  const ctl = 0x01c11100, cfg = 0x01c1417c, tsr = control[1];
  const events = [link, ...control];
  function modify(address: number, value: number): void {
    events.push(address, STORE | address, value);
  }
  function delay(resume: number, count: number): void {
    // Initialize the stack counter, then read, decrement, store and reread through -1.
    const iterations = count + 1;
    events.push(resume, count, tsr | 0x4000, tsr, resume, resume, SP, 1 + iterations, 2 * iterations, 0xffffffff);
  }

  modify(cfg, 0);
  for (let i = 0; i < 3; i++) modify(ctl, 0);
  delay(0x118142a0, 2);
  for (const value of [0, 0x100, 0x100, 0x110, 0x110, 0x100]) modify(ctl, value);
  delay(0x118142ec, 300);
  // Fixed divider settings for PLL_ARGS, with a ready read on each side of the update.
  events.push(STORE | (ctl + 0x10), PLL_ARGS[1], STORE | (ctl + 0x14), 0x8000, STORE | (ctl + 0x28), 0x8001);
  events.push(ctl + 0x3c);
  for (const [offset, divisor] of [[0x18, 0], [0x1c, 1], [0x60, 3], [0x68, 0], [0x20, 4], [0x6c, 5]]) {
    events.push(STORE | (ctl + offset), 0x8000 | divisor);
  }
  modify(ctl + 0x38, 1);
  events.push(ctl + 0x3c);
  delay(0x118143cc, 40);
  modify(ctl, 0x108);
  delay(0x118143da, 300);
  modify(ctl, 0x109);
  events.push(STORE | (ctl + 4), 0x17);
  modify(cfg, 0x10);
  modify(cfg + 12, 0);
  // Return via saved A16, not the last delay's B3, after two store-tail idles.
  events.push(link, link, 0xffffffff, SP, 2, link, ...control);
  return events;
}

function startupWindow(seed: number, low: number, callback = 0): Buffer {
  let csr = (seed ? 0x12340040 : 0) | low;
  let tsr = 0x50000000 | (low ^ (seed ? 1 : 0));
  if (callback) tsr |= 2;
  const ier = seed ? 0x3fa : 0;
  const control = (): Control => [csr, tsr, ier, 0x11800000, 0, 0x150];
  const events = [MAIN, ...control()];
  function call(target: number, link: number, ...body: number[]): void {
    events.push(target, link, csr, tsr, ier, ...body, link, 5);
  }

  call(0x11817380, MAIN + 4); // Save dispatch links through A3 instead of B3.
  call(0x11815a20, MAIN + 0x18, 0x01e27000, 3, 0, 3);
  // The first visit labels idle cycles. Only the controller return issues DINT.
  const dint = MAIN + 0x20;
  events.push(dint, csr);
  call(0x11815d84, dint);
  events.push(dint, csr);
  tsr = (tsr & ~3) | ((tsr & 1) << 1);
  events.push(2, dint, ...control());
  csr &= ~1;
  events.push(1, dint, ...control());

  const pllLink = MAIN + 0x40;
  const live = !callback && low === (seed ? 3 : 0);
  call(PLL, pllLink, ...PLL_ARGS, ...(live ? pllSetup(pllLink, control()) : []));
  call(0x11816860, MAIN + 0x44);
  for (const [offset, bit] of [[0x90, 24], [0x94, 25], [0x94, 26], [0x90, 27], [0x1c, 13], [0x18, 7], [0x1c, 5]]) {
    events.push(STORE | (0x01e26000 + offset), 1 << bit);
  }
  events.push(STORE | 0x68000004, 0x80, STORE | 0x68000010, 0x10128091);
  for (const [i, target] of INITIALIZERS.entries()) {
    call(target, MAIN + 0xc4 + 4 * i);
    if (callback && target === SPI) csr = 0x11000003;
  }
  if (callback) csr = callback;

  // Pending GPIO stores straddle the current CSR read, B0 update and forced enable.
  events.push(STORE | 0x01e26094, 1 << 24, MAIN + 0x150, csr);
  events.push(STORE | 0x01e26094, 1 << 25, MAIN + 0x154, csr, csr);
  events.push(STORE | 0x01e26090, 1 << 27, STORE | 0x01e26090, 1 << 26);
  events.push(MAIN + 0x158, csr, csr | 1);
  csr |= 1;
  events.push(1, MAIN + 0x158, ...control());
  call(COMMAND, MAIN + 0x164);
  call(0x11804a84, MAIN + 0x168);
  events.push(MAIN + 0x170, csr);
  events.push(COMMAND, MAIN + 0x164, csr, tsr, ier, COMMAND, ...control());
  return words(...events);
}

export function* startupInterruptTrials(): Generator<[label: string, record: Buffer]> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (let low = 0; low < 4; low++) {
      yield [`seed 0x${seed.toString(16)}, CSR low ${low}`, startupWindow(seed, low)];
    }
  }
  for (const gie of [0, 1]) yield [`changed callback ${gie}`, startupWindow(0, gie, 0x24000002 | gie)];
  yield ["isolated PLL", words(...pllSetup(0x11800000, [3, 2, 0x130, 0, 0, 0]))];
}

export function checkStartupInterrupts(bytes: Uint8Array): void {
  let offset = 0;
  for (const [label, expected] of startupInterruptTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) {
      throw new Error(`unexpected startup interrupt result (${label})`);
    }
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing startup interrupt data");
}
