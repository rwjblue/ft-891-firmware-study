// DSP 02-05 UART0 INT6 snapshots, including the task calls within the wrapped exchange.
const RING_SIZE = 32, FILL = 0x5a;
const DEFAULT_WORD = 0x0032, SLOT_52 = 0x52, NO_STORE = 0xff;
// EVTCLR1 tag and little-endian mask for event 38; UART byte offsets have bit 7 set for reads.
const CLEAR = [0x40, 1 << 6, 0, 0, 0];
const RBR = 0x80, IIR = 0x88, LSR = 0x94, MSR = 0x98, THR = 0, IER = 4;

export function* uartInterruptTrial(changeDefault: boolean): Generator<Buffer> {
  const tx = Buffer.alloc(RING_SIZE, FILL), rx = Buffer.from(tx);
  let word = DEFAULT_WORD;
  let start = 0, received = 0, consumed = 0, queued = 0, sent = 0;

  function receive(byte: number): void {
    rx[(start + received) % RING_SIZE] = byte;
    received++;
  }

  function snapshot(events: number[], writtenSlot = NO_STORE): Buffer {
    const result = Buffer.alloc(84 + events.length);
    const busy = queued !== sent;
    // The 80-byte ring block contains both full buffers, not just live entries.
    result.writeUInt16LE(busy ? 3 : 1, 0);
    result.writeUInt16LE((start + sent) % RING_SIZE, 2);
    result.writeUInt16LE((start + queued) % RING_SIZE, 4);
    result.writeUInt16LE(queued - sent, 6);
    result.writeUInt16LE(Number(busy), 8);
    tx.copy(result, 10);
    result.writeUInt16LE((start + consumed) % RING_SIZE, 42);
    result.writeUInt16LE((start + received) % RING_SIZE, 44);
    result.writeUInt16LE(received - consumed, 46);
    rx.copy(result, 48);
    result.writeUInt16LE(word, 80);
    result[82] = writtenSlot;
    result[83] = events.length;
    result.set(events, 84);
    return result;
  }

  for (let value = 0; value < 256; value++) {
    const events = [...CLEAR, IIR, value];
    if ((value & 1) === 0) {
      const cause = (value >> 1) & 7, data = value ^ 0x5b;
      if (cause === 2 || cause === 6) {
        events.push(RBR, data);
        receive(data);
      } else if (cause === 0 || cause === 3) {
        events.push(cause === 0 ? MSR : LSR, data);
      }
      events.push(IIR, 1); // No further interrupt pending.
    }
    yield snapshot(events);
  }
  // A full RX ring still accepts a byte: overwrite at the head without advancing it or capping the count.
  receive(0x22);
  yield snapshot([...CLEAR, IIR, 4, RBR, 0x22, IIR, 1]);

  // Reset the rings and wrap both at slot 31; TX has not been used yet.
  start = 31;
  rx.fill(FILL);
  received = 0;
  if (changeDefault) word = 0xd00d;
  const arrivals = [...CLEAR];
  for (const [cause, byte] of [[4, 0xf0], [0xcc, 0x52], [4, 0x32], [4, 0], [12, 0xd2]]) {
    receive(byte);
    arrivals.push(IIR, cause, RBR, byte);
  }
  yield snapshot([...arrivals, IIR, 1]);

  for (const reply of [[5, 2], [], [], [6], [0x32, 0]]) {
    consumed++;
    // The high byte commits slot 0x52 even if its value is already the default.
    const writtenSlot = consumed === 4 ? SLOT_52 : NO_STORE;
    if (writtenSlot === SLOT_52) word = DEFAULT_WORD;
    for (const byte of reply) {
      tx[(start + queued) % RING_SIZE] = byte;
      queued++;
    }
    yield snapshot(consumed === 1 ? [IER, 3] : [], writtenSlot);
  }

  yield snapshot([...CLEAR, IIR, 2, LSR, 0, IIR, 1]); // TX still blocked.
  for (const batch of [[5, 2], [6, 0x32, 0]]) {
    const events = [...CLEAR];
    for (const byte of batch) {
      events.push(IIR, sent === 0 ? 0xc2 : 2, LSR, 0x20, THR, byte);
      sent++;
    }
    if (sent === queued) events.push(IER, 1, IIR, 2); // Extra TX cause must not read LSR or send.
    yield snapshot([...events, IIR, 1]);
  }
}

export function checkUartInterrupts(bytes: Uint8Array): { records: number } {
  let offset = 0, records = 0;
  for (const changeDefault of [false, true]) {
    let step = 0;
    for (const expected of uartInterruptTrial(changeDefault)) {
      const end = offset + expected.length;
      if (!expected.equals(bytes.subarray(offset, end))) {
        throw new Error(`unexpected UART0 INT6 result at step ${step} (changed default: ${changeDefault})`);
      }
      offset = end;
      step++;
    }
    records += step;
  }
  if (offset !== bytes.length) throw new Error("unexpected trailing UART0 INT6 data");
  return { records };
}
