// DSP 02-05 synthetic McASP0 stream startup traffic, not peripheral emulation.
import { dmaSetup } from "./dma.ts";
import { words } from "./words.ts";

const CC = 0x01c00000, MCASP = 0x01d00000;
const STORE = 0x80000000, MAX = 0xffffffff, DATA = 1 << 5;

export function streamTrial(seed: number, busy: boolean): Buffer {
  const events: Buffer[] = [];
  function store(address: number, value: number): void {
    events.push(words(STORE | address, value));
  }
  function update(address: number, before: number, after: number): void {
    events.push(words(address, before, STORE | address, after));
  }
  function write(offset: number, value: number): void {
    store(MCASP + offset, value);
  }
  function change(offset: number, before: number, after: number): void {
    update(MCASP + offset, before, after);
  }

  for (const bit of [24, 25, 26]) store(0x01e26090, 1 << bit);
  store(0x01e26094, 1 << 27);
  const reset = words(STORE | (MCASP + 0x60), 0, STORE | (MCASP + 0xa0), 0);
  events.push(reset);
  for (const offset of [0x308, 0x30c, 0x314, 0x31c, 0x348, 0x34c]) store(CC + offset, MAX);
  // Two read-modify-writes per field, even for queues already set to zero.
  for (const offset of [0x240, 0x244, 0x248, 0x24c, 0x260]) {
    if (offset === 0x260) store(CC + 0x384, MAX);
    for (let i = 0; i < 16; i++) update(CC + offset, 0, 0);
  }
  update(0x01800104, seed, (seed & ~0x7f00) | (8 << 8));
  // The earlier access grant survives; queue and request registers start clear.
  events.push(dmaSetup(0, MAX));
  update(0x01800108, seed, (seed & ~0x7f) | 61);
  events.push(reset);
  for (const fifo of [0x1018, 0x1010]) {
    write(fifo, 0x101);
    change(fifo, 0x101, 0x10101);
  }

  // Two 32-bit slots with 24 data bits, MSB first. RX pads with bit 23.
  for (const [offset, rotate, pad] of [[0x64, 2, (2 << 13) | (23 << 8)], [0xa4, 6, 0]]) {
    write(offset, (1 << 24) - 1);
    write(offset + 4, (1 << 15) | pad | (15 << 4) | rotate);
  }
  const frame = (2 << 7) | (1 << 4) | 1;
  write(0x6c, frame);
  write(0xac, frame);
  for (const offset of [0x70, 0x74, 0x70, 0x74, 0x70]) change(offset, 0, 0);
  change(0x70, 0, 0x80);
  write(0x88, 0xff0005);
  write(0xb0, 0x80);
  write(0xb4, 0x8000);
  change(0xb0, 0x80, 0);
  change(0xb0, 0, 0x80);
  write(0xc8, 0xff0005);
  write(0x78, MAX);
  write(0xb8, MAX);
  for (const [serializer, mode] of [[0x180, 2], [0x184, 1]]) {
    change(serializer, 0, 0);
    change(serializer, 0, mode);
  }
  const outputs = (1 << 27) | (1 << 1);
  change(0x10, 0, 0);
  change(0x14, 0, outputs);
  change(0x14, outputs, outputs);
  change(0xbc, 0, 0);
  change(0x7c, 0, 0);

  let control = 0;
  function release(bit: number): void {
    const old = control;
    control |= 1 << bit;
    change(0x44, old, control);
    events.push(words(MCASP + 0x44, control));
  }
  function wait(...statuses: number[]): void {
    for (const status of busy ? statuses : [0]) events.push(words(MCASP + 0xc0, status));
  }

  release(9);
  release(1);
  wait(DATA, MAX, MAX ^ DATA);
  for (const mask of [1, 2]) {
    store(CC + 0x2240, mask);
    update(CC + 0x308, MAX, MAX);
  }
  update(CC + 0x2230, 0, 1);
  update(CC + 0x2230, 1, 3);
  write(0xc0, 0xffff);
  write(0x80, 0xffff);
  write(0xc0, 0xffff);
  release(10);
  write(0x80, 0xffff);
  release(2);
  wait(MAX, DATA, DATA, 0);
  for (const bit of [11, 12, 3, 4]) release(bit);
  return Buffer.concat(events);
}

export function* streamTrials(): Generator<[label: string, record: Buffer]> {
  for (const seed of [0, 0x5a5a5a5a]) {
    for (const busy of [false, true]) yield [`seed ${seed}, busy=${busy}`, streamTrial(seed, busy)];
  }
}

export function checkStream(bytes: Uint8Array): void {
  let offset = 0;
  for (const [label, expected] of streamTrials()) {
    const end = offset + expected.length;
    if (!expected.equals(bytes.subarray(offset, end))) throw new Error(`unexpected McASP0 startup (${label})`);
    offset = end;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing McASP0 startup data");
}
