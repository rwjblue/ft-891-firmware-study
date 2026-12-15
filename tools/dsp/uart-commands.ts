// DSP 02-05 UART0 task snapshots, using the caller's independently checked write-enable mask.
import { checkUartWriteMaskPrefix, UART_WRITE_MASK_BYTES } from "./uart-write-mask.ts";

const SLOTS = UART_WRITE_MASK_BYTES, BANK = 4, READY = BANK + 2 * SLOTS, DVS = READY + 2;
const DVS_WORDS = 10, WRITTEN = DVS + 2 * DVS_WORDS, HEADER_BYTES = WRITTEN + 3;
const PORT_BYTES = 6, NO_STORE = 0xff;

export function* commandTrial(mask: Uint8Array, highPayloads: boolean): Generator<Buffer> {
  const enables = mask instanceof Uint8Array && mask.length === SLOTS ? Buffer.from(mask) : undefined;
  if (!enables || enables.some(enable => enable > 1)) {
    throw new Error("expected 128 binary write enables for UART0 task");
  }
  const bank = Array.from({ length: SLOTS }, (_, i) => 0x4100 + 0x101 * i);
  let dvs = Array<number>(DVS_WORDS).fill(0);
  let ready = 0, lo = 0, hi = 0;

  function record(state: 0 | 1 | 2, op: number, reply: number[] = [], written = NO_STORE, meter = 0): Buffer {
    const portLength = PORT_BYTES * reply.length;
    const row = Buffer.alloc(HEADER_BYTES + portLength);
    row.set([state, op, lo, hi]);
    bank.forEach((word, slot) => row.writeUInt16LE(word, BANK + 2 * slot));
    row.writeUInt16LE(ready, READY);
    dvs.forEach((word, i) => row.writeUInt16LE(word, DVS + 2 * i));
    row.set([written, meter, portLength], WRITTEN);
    // Each UART byte sets IER, writes THR, then restores IER.
    reply.forEach((byte, i) => row.set([4, 3, 0, byte, 4, 1], HEADER_BYTES + PORT_BYTES * i));
    return row;
  }

  for (let op = 0; op < 256; op++) {
    if (op !== 0xf0) yield record(0, op);
  }
  ready = 1;
  yield record(0, 0xf0, [5, 2]);

  function* writePoll(op: number, word: number, enabled: boolean): Generator<Buffer> {
    yield record(1, op);
    lo = word & 0xff;
    yield record(2, op);
    hi = word >>> 8;
    if (enabled) bank[op] = word;
    yield record(0, op, [6], enabled ? op : NO_STORE);
    const reply = op === 0x70 ? [5, 2] : [bank[op] & 0xff, bank[op] >>> 8];
    yield record(0, op | 0x80, reply, NO_STORE, op === 0x21 || op === 0x25 ? op : 0);
  }

  for (let op = 0; op < SLOTS; op++) {
    const word = op === 0x52 && !highPayloads ? 0x0032 : (highPayloads ? 0xf080 : 0x7f00) + op;
    yield* writePoll(op, word, enables[op] === 1);
  }
  yield* writePoll(0x52, 0xaa55, false);
  yield* writePoll(0x49, 0x1234, true);

  for (const tx of [false, true]) {
    dvs = [0x12, 0, 0, 0, 0, 0, 0, 1, 16, 0x13];
    yield record(1, 0x52);
    dvs.fill(0);
    if (tx) {
      dvs[1] = 0x12;
      dvs[6] = 0x13;
    }
    yield record(1, 0x52, [0xc7, 0x10, 0xc7, 0x3f, 0xc7, 0x21, 0xc7, 0x42]);
    yield record(1, 0x52); // A second empty call does not repeat notifications.
    dvs[3] = 3;
    dvs[5] = 4;
    lo = 0x81;
    yield record(2, 0x52);
    dvs[3] = dvs[5] = 0;
    yield record(2, 0x52, tx ? [0xc7, 0x22, 0xc7, 0x43] : []);
    hi = 0xf0;
    bank[0x52] = 0xf081;
    yield record(0, 0x52, [6], 0x52);
    yield record(0, 0x52); // Bad parser state drops the incoming version poll.
  }
}

export function checkUartCommands(bytes: Uint8Array, mask: Uint8Array): void {
  let offset = 0;
  for (const highPayloads of [false, true]) {
    let call = 0;
    for (const expected of commandTrial(mask, highPayloads)) {
      call++;
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected UART0 task result at call ${call} (high payloads: ${highPayloads})`);
      }
      offset = end;
    }
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing UART0 task data");
}

export function checkUartCommandsReport(bytes: Uint8Array) {
  const { mask, counts } = checkUartWriteMaskPrefix(bytes);
  checkUartCommands(bytes.subarray(UART_WRITE_MASK_BYTES), mask);
  return counts;
}
